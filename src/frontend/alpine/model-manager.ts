// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Model manager — browse the host catalog, download catalog entries or GGUF
 * blobs from user-supplied URLs with progress + resume, verify SHA-256, and
 * manage browser storage. Downloads honor the instance policy flag.
 *
 * Alpine usage: `x-data="modelManager()"`.
 *
 * @module alpine/model-manager
 */

import { formatSize as sharedFormatSize, } from "../../utils/format-size";
import { downloadCatalogEntry as runCatalogDownload, filenameFromUrl, } from "./catalog-download";
import { t, } from "./i18n";
import { detectLocalInferenceSupport, } from "./local-inference";
import {
  browserSourceOptions,
  type CatalogModel,
  type EnabledSourceSelection,
  fetchCapability,
  fetchCatalog,
  filterCatalogBySources,
  type LocalInferenceCapability,
} from "./model-catalog";
import { downloadModel, type DownloadProgress, sha256Hex, } from "./model-downloader";
import {
  isIndexedDBAvailable,
  type ModelByteStore,
  type StoredModelSummary,
} from "./model-storage";
import {
  defaultModelStore,
} from "./model-storage-idb";

/** Injectable seams for tests. */
export interface ModelManagerDeps {
  loadCatalog?: () => Promise<CatalogModel[]>;
  store?: ModelByteStore;
  download?: typeof downloadModel;
  digest?: typeof sha256Hex;
  loadCapability?: () => Promise<LocalInferenceCapability>;
}

/** Reactive state + actions for the model manager component. */
export interface ModelManagerState {
  catalog: CatalogModel[];
  stored: StoredModelSummary[];
  usageBytes: number;
  loading: boolean;
  error: string | null;
  catalogError: string | null;
  downloadingId: string | null;
  progress: DownloadProgress | null;
  downloadUrl: string;
  downloadSha: string;
  downloadId: string;
  webgpu: boolean;
  indexedDB: boolean;
  downloadsAllowed: boolean;
  enabledSources?: EnabledSourceSelection;
  sourceOptions: string[];
  selectedSource: string;
  init(): Promise<void>;
  refresh(): Promise<void>;
  downloadFromUrl(): Promise<void>;
  downloadCatalogEntry(modelId: string,): Promise<void>;
  storedFiles(modelId: string,): number;
  setSource(source: string,): Promise<void>;
  cancelDownload(): void;
  removeModel(modelId: string,): Promise<void>;
  formatSize(bytes: number,): string;
}
/**
 * Alpine component state; `deps` are injectable seams for tests.
 * @param deps
 * @returns the model manager state.
 */
export function createModelManager(deps: ModelManagerDeps = {},): ModelManagerState {
  const loadCatalog = deps.loadCatalog ?? fetchCatalog;
  const loadCapability = deps.loadCapability ?? fetchCapability;
  const digest = deps.digest ?? sha256Hex;
  const download = deps.download ?? downloadModel;
  let controller: AbortController | null = null;
  let rawCatalog: CatalogModel[] = [];
  const sourceStorageKey = "looplore:model-download-source";

  const state: ModelManagerState = {
    catalog: [],
    stored: [],
    usageBytes: 0,
    loading: false,
    error: null,
    catalogError: null,
    downloadingId: null,
    progress: null,
    downloadUrl: "",
    downloadSha: "",
    downloadId: "",
    webgpu: false,
    indexedDB: false,
    downloadsAllowed: true,
    sourceOptions: ["huggingface",],
    selectedSource: "huggingface",

    async init(): Promise<void> {
      const support = detectLocalInferenceSupport();
      this.webgpu = support.webgpu;
      this.indexedDB = isIndexedDBAvailable();
      await this.refresh();
      try {
        const capability = await loadCapability();
        this.downloadsAllowed = capability.downloadsAllowed;
        this.enabledSources = capability.enabledSources;
        this.sourceOptions = browserSourceOptions(capability.enabledSources,);
        const saved = typeof localStorage !== "undefined" ? localStorage.getItem(sourceStorageKey,) : null;
        const preferred = (saved && this.sourceOptions.includes(saved,))
          ? saved
          : (capability.defaultSource && this.sourceOptions.includes(capability.defaultSource,)
            ? capability.defaultSource
            : (this.sourceOptions[0] ?? "huggingface"));

        this.selectedSource = preferred;
      } catch {
        /* capability unreachable — fail open, the manifest stays fail-closed */
      }

      try {
        rawCatalog = await loadCatalog();
        this.catalog = filterCatalogBySources(rawCatalog, this.enabledSources, this.selectedSource,);
        if (this.enabledSources !== undefined && rawCatalog.length > 0 && this.catalog.length === 0) {
          this.catalogError = t("settings.catalogUnavailable",);
        }
      } catch {
        this.catalogError = t("settings.catalogUnavailable",);
      }
    },

    async setSource(source: string,): Promise<void> {
      if (!this.sourceOptions.includes(source,)) { return; }
      this.selectedSource = source;
      try {
        localStorage.setItem(sourceStorageKey, source,);
      } catch { /* ignore */ }

      this.catalog = filterCatalogBySources(rawCatalog, this.enabledSources, this.selectedSource,);
    },

    async refresh(): Promise<void> {
      this.loading = true;
      try {
        const store = deps.store ?? defaultModelStore();
        this.stored = await store.list();
        this.usageBytes = await store.usageBytes();
      } finally {
        this.loading = false;
      }
    },

    async downloadFromUrl(): Promise<void> {
      if (!this.downloadsAllowed) {
        this.error = t("settings.modelDownloadsDisabled",);
        return;
      }

      const url = this.downloadUrl.trim();
      if (!/^https?:\/\//.test(url,)) {
        this.error = t("settings.modelUrlInvalid",);
        return;
      }

      const modelId = this.downloadId.trim() || filenameFromUrl(url,);
      if (!modelId) {
        this.error = t("settings.modelNameDeriveFailed",);
        return;
      }

      const store = deps.store ?? defaultModelStore();
      this.error = null;
      this.downloadingId = modelId;
      this.progress = { loadedBytes: 0, totalBytes: undefined, };
      controller = new AbortController();
      try {
        const prefix = (await store.load(modelId,))?.bytes;
        const expected = this.downloadSha.trim() || undefined;
        const bytes = await download({
          url,
          expectedSha256: expected,
          resumeFrom: prefix,
          signal: controller.signal,
          onProgress: (snapshot,) => {
            this.progress = snapshot;
          },
        },);

        await store.save(modelId, {
          bytes,
          sha256: expected ?? await digest(bytes,),
          updatedAt: Date.now(),
        },);

        this.downloadUrl = "";
        this.downloadSha = "";
        this.downloadId = "";
        await this.refresh();
      } catch (cause) {
        this.error = cause instanceof Error ? cause.message : t("settings.modelDownloadFailed",);
      } finally {
        controller = null;
        this.downloadingId = null;
        this.progress = null;
      }
    },

    async downloadCatalogEntry(modelId: string,): Promise<void> {
      if (!this.downloadsAllowed) {
        this.error = t("settings.modelDownloadsDisabled",);
        return;
      }

      // Re-check source gating at download time: never silently fall back to HF.
      const entry = filterCatalogBySources(rawCatalog, this.enabledSources, this.selectedSource,).find((item,) =>
        item.id === modelId
      );

      if (!entry) {
        this.error = t("settings.catalogEntryMissing",);
        return;
      }

      const store = deps.store ?? defaultModelStore();
      this.error = null;
      this.downloadingId = modelId;
      this.progress = { loadedBytes: 0, totalBytes: undefined, };
      controller = new AbortController();
      try {
        await runCatalogDownload({
          entry,
          store,
          download,
          digest,
          signal: controller.signal,
          onProgress: (snapshot,) => {
            this.progress = snapshot;
          },
        },);

        await this.refresh();
      } catch (cause) {
        this.error = cause instanceof Error ? cause.message : t("settings.modelDownloadFailed",);
      } finally {
        controller = null;
        this.downloadingId = null;
        this.progress = null;
      }
    },

    storedFiles(modelId: string,): number {
      const prefix = `${modelId}/`;
      return this.stored.filter((entry,) => entry.id.startsWith(prefix,)).length;
    },

    cancelDownload(): void {
      controller?.abort();
    },

    async removeModel(modelId: string,): Promise<void> {
      const store = deps.store ?? defaultModelStore();
      await store.remove(modelId,);
      await this.refresh();
    },

    formatSize(bytes: number,): string {
      return sharedFormatSize(bytes,);
    },
  };

  return state;
}

globalThis.modelManager = function(): ModelManagerState {
  return createModelManager();
};
