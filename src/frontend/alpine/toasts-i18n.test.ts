import "./i18n.test-helper";
import { describe, expect, test, } from "bun:test";
import { t, } from "./i18n";

describe("localized action toasts", () => {
  test("notification toast interpolates the chat name", () => {
    const named = t("toasts.newMessage", { name: "General", },);
    expect(named,).toContain("General",);
    expect(named,).not.toContain("{name}",);

    const untitled = t("toasts.newMessage", { name: t("chats.untitledChat",), },);
    expect(untitled,).toContain(t("chats.untitledChat",),);
    expect(untitled,).not.toContain("{name}",);
  });

  test("representative action keys resolve instead of falling back to the key", () => {
    [
      "toasts.messageArchived",
      "toasts.failedArchiveMessage",
      "toasts.messageRestored",
      "toasts.failedRestoreMessage",
      "toasts.failedPurgeArchived",
      "toasts.failedAddTag",
      "toasts.failedRemoveTag",
      "toasts.failedRenameTag",
      "toasts.failedDismiss",
      "toasts.urlCopied",
      "toasts.failedDownload",
      "toasts.assetDeleted",
      "toasts.characterSaved",
      "toasts.failedSaveCharacter",
      "toasts.avatarUploadFailed",
      "toasts.avatarUploadedApply",
      "toasts.avatarClearedApply",
      "toasts.assetUnlinked",
      "toasts.failedUnlinkAsset",
      "toasts.characterDetailUnavailable",
      "toasts.failedLoadCharacter",
      "toasts.characterNotLoaded",
      "toasts.failedStartChat",
      "toasts.characterDeleted",
      "toasts.failedDeleteCharacter",
      "toasts.failedLoadQuests",
      "toasts.questDeleted",
      "toasts.failedDeleteQuest",
      "toasts.questUpdated",
      "toasts.chooseDestinationFirst",
      "toasts.timelineCreated",
      "toasts.failedCreateTimeline",
      "toasts.failedCreateChat",
    ].forEach((key,) => {
      const value = t(key,);
      expect(value,).not.toBe(key,);
      expect(value.length,).toBeGreaterThan(0,);
    },);
  });

  test("count placeholder interpolates", () => {
    const value = t("toasts.purgedArchivedCount", { count: 3, },);
    expect(value,).toContain("3",);
    expect(value,).not.toContain("{count}",);
  });
});
