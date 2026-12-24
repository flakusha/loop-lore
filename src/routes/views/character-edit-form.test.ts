/**
 * Tests for views/character-edit-form (buildEditFormHtml).
 */
import { describe, expect, test, } from "bun:test";
import { buildEditFormHtml, type EditFormValues, } from "./character-edit-form";
import { INTERNAL_TRAITS_SECTION, } from "./character-edit-sections";

const BASE: EditFormValues = {
  name: "Aria",
  desc: "A singer",
  systemPrompt: "You are Aria.",
  personality: "warm",
  appearance: "Tall with silver hair",
  defaultOutfit: "Travel cloak",
  welcome: "Hello!",
  alternateGreetings: [],
  scenario: "At the tavern",
  mesExample: "<user>hi</user>",
  postHistory: "keep it short",
  avatarHtml: '<img src="/api/assets/av1/thumb" />',
  avatarId: "av1",
  avatarRemoveBtn: '<button id="remove-avatar">Remove</button>',
  characterId: "actor-aria",
  contentRating: "nsfw_moderate",
  contentVersion: 4,
  avatarFocusX: 50,
  avatarFocusY: 50,
  growthMode: "dynamic",
  llmAssistEnabled: false,
  arcStage: "introduction",
  arcDescription: "",
  recentEntries: [],
  voiceDescription: "",
  voiceSampleAssetId: "",
  voiceSampleMimeType: null,
  voiceSampleFilename: null,
  actorPinProvider: "pin-prov",
  actorPinModel: "pin-model",
  rigManifestAssetId: "",
  rigManifestName: "",
};

describe("views/character-edit-form", () => {
  test("renders avatar focus sliders with saved values", () => {
    const html = buildEditFormHtml({ ...BASE, avatarFocusX: 25, avatarFocusY: 80, },);
    expect(html,).toContain('id="edit-avatar-focus-x"',);
    expect(html,).toContain('id="edit-avatar-focus-y"',);
    expect(html,).toContain('value="25"',);
    expect(html,).toContain('value="80"',);
    expect(html,).toContain("updateAvatarFocusPreview",);
    expect(html,).toContain('id="char-data-version" value="4"',);
    expect(html,).toContain('id="char-avatar-id" value="av1"',);
  });

  test("renders core fields", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain("Aria",);
    expect(html,).toContain("A singer",);
    expect(html,).toContain("You are Aria.",);
    expect(html,).toContain("warm",);
    expect(html,).toContain("At the tavern",);
    expect(html,).toContain("keep it short",);
  });

  test("renders saved alternate greetings escaped with add control", () => {
    const html = buildEditFormHtml({
      ...BASE,
      alternateGreetings: ["<b>Hi</b>", "Second greeting",],
    },);

    expect(html,).toContain('data-testid="alternate-greetings-editor"',);
    expect(html,).toContain("&lt;b&gt;Hi&lt;/b&gt;",);
    expect(html,).not.toContain("<b>Hi</b>",);
    expect(html,).toContain("Second greeting",);
    expect(html,).toContain("initAlternateGreetings",);
  });

  test("renders the gallery picker button next to the avatar controls", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain('data-testid="avatar-pick-gallery"',);
    expect(html,).toContain('id="avatar-preview"',);
  });

  test("renders voice upload and remove controls", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain('id="char-voice-id"',);
    expect(html,).toContain('id="char-voice-remove"',);
    expect(html,).toContain("clearVoiceSample",);
    expect(html,).toContain('accept="audio/*"',);
  });

  test("renders actor pin inputs with current values, escaped", () => {
    const html = buildEditFormHtml({ ...BASE, actorPinProvider: "prov-<x>", actorPinModel: "mod-&-y", },);
    expect(html,).toContain('id="edit-actor-pin-provider"',);
    expect(html,).toContain('value="prov-&lt;x&gt;"',);
    expect(html,).toContain('id="edit-actor-pin-model"',);
    expect(html,).toContain('value="mod-&amp;-y"',);
    expect(html,).not.toContain("prov-<x>",);
    expect(html,).toContain("onActorPinProviderInput",);
    expect(html,).toContain("initActorPinTosWarning",);
    expect(html,).toContain("onActorPinTosAckChange",);
    expect(html,).toContain('id="edit-actor-pin-tos-warning"',);
    expect(html,).toContain('id="edit-actor-pin-tos-ack"',);
  });

  test("renders content rating selector with current rating selected", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain("edit-content-rating",);
    expect(html,).toContain('value="nsfw_moderate" selected',);
    expect(html,).toContain('value="nsfw_extreme"',);
  });

  test("escapes user-controlled fields (TASK-character-edit-form-renders-unescaped-user-fields-stored-xss)", () => {
    const raw: EditFormValues = {
      ...BASE,
      name: "<script>alert(1)</script>",
      desc: "<b>bold</b>",
      characterId: "evil'); alert(1); ('",
    };

    const html = buildEditFormHtml(raw,);
    // Raw script tag must NOT appear verbatim.
    expect(html,).not.toContain("<script>alert(1)</script>",);
    // Each dangerous char must be HTML-encoded.
    expect(html,).toContain("&lt;script&gt;alert(1)&lt;/script&gt;",);
    expect(html,).toContain("&lt;b&gt;bold&lt;/b&gt;",);
    // characterId inside an onclick string must not break out of the quote.
    expect(html,).toContain("evil&#x27;); alert(1); (&#x27;",);
    expect(html,).not.toContain("evil'); alert(1); ('",);
  });

  test("renders growth section with server seed values", () => {
    const html = buildEditFormHtml({ ...BASE, growthMode: "static", arcStage: "crisis", arcDescription: "The fall", },);
    expect(html,).toContain("character-growth-section",);
    expect(html,).toContain("characterGrowthEditor",);
    expect(html,).toContain("initialMode: 'static'",);
    expect(html,).toContain('<option value="crisis" selected>',);
    expect(html,).toContain("The fall",);
  });

  test("renders growth recent entries with escaping", () => {
    const html = buildEditFormHtml({
      ...BASE,
      recentEntries: [
        { axis: "trait", reason: "<b>Growth</b>", recordedAt: "2026-01-01", },
      ],
    },);

    expect(html,).toContain("character-growth-entries",);
    expect(html,).toContain("&lt;b&gt;Growth&lt;/b&gt;",);
    expect(html,).not.toContain("<b>Growth</b>",);
  });

  test("includes internal traits section", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain("internal-traits-section",);
    expect(html,).toContain("add-aspiration",);
  });

  test("internal traits section has balanced div nesting (FE-028)", () => {
    const opens = INTERNAL_TRAITS_SECTION.match(/<div[\s>]/g,)?.length ?? 0;
    const closes = INTERNAL_TRAITS_SECTION.match(/<\/div>/g,)?.length ?? 0;
    expect(opens,).toBe(closes,);
  });

  test("embeds avatar html and remove button", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain("/api/assets/av1/thumb",);
    expect(html,).toContain("remove-avatar",);
  });

  test("renders placeholder avatar when none", () => {
    const noAvatar: EditFormValues = {
      ...BASE,
      avatarHtml: "<span>👤</span>",
      avatarId: "",
      avatarRemoveBtn: "",
    };

    const html = buildEditFormHtml(noAvatar,);
    expect(html,).toContain("👤",);
    expect(html,).not.toContain("remove-avatar",);
  });

  test("includes actor sub-resource panels section", () => {
    const html = buildEditFormHtml(BASE,);
    // Outer panel container
    expect(html,).toContain("actor-panels-section",);
    // Per-panel test hooks and Alpine factory bindings
    expect(html,).toContain("actorLicensingFactory(actorId)",);
    expect(html,).toContain("actorEntitiesFactory(actorId, 'notes')",);
    expect(html,).toContain("actorEntitiesFactory(actorId, 'items')",);
    expect(html,).toContain("actorEntitiesFactory(actorId, 'lore-entries')",);
    expect(html,).toContain("actorSystemsFactory(actorId)",);
    expect(html,).toContain("actorTraitsFactory(actorId)",);
    expect(html,).toContain("actorEmotionAvatarsFactory(actorId)",);
    // characterId is escaped into the x-data scope (XSS safety on the actor id)
    expect(html,).toContain("x-data=\"{ actorId: 'actor-aria' }\"",);
    // Real panel bodies are inlined (not empty mount points)
    expect(html,).toContain("licensing-form",);
    expect(html,).toContain("entities-list",);
    expect(html,).toContain("systems-message",);
    expect(html,).toContain("traits-message",);
    expect(html,).toContain("emotion-avatars-message",);
  });

  test("the emotion-avatar panel ships the re-roll controls", () => {
    const html = buildEditFormHtml(BASE,);
    // Seed options (explicit base seed + reuse-the-recorded-seed).
    expect(html,).toContain('x-model.number="seed"',);
    expect(html,).toContain('x-model="reuseSeed"',);
    // Re-roll entry points: the whole batch, the selected subset, one slot.
    expect(html,).toContain("regenerate()",);
    expect(html,).toContain("regenerate(selectedEmotions)",);
    expect(html,).toContain("regenerate([variant.emotion])",);
    // The emotion picker is driven by the plugin's full emotion list.
    expect(html,).toContain('x-for="emotion in emotionTypes"',);
  });

  test("escapes characterId in panel data scope", () => {
    const html = buildEditFormHtml({ ...BASE, characterId: "evil'); alert(1); ('", },);
    expect(html,).toContain("x-data=\"{ actorId: 'evil&#x27;); alert(1); (&#x27;' }\"",);
    expect(html,).not.toContain("x-data=\"{ actorId: 'evil'); alert(1); (' }\"",);
  });

  test("includes rich-extension-editor section bound to factory", () => {
    const html = buildEditFormHtml(BASE,);
    expect(html,).toContain("character-extension-editor-section",);
    expect(html,).toContain("characterExtensionEditorFactory('actor-aria', undefined,)",);
    // Panel body is inlined (not an empty mount point).
    expect(html,).toContain("extension-editor-payload",);
    expect(html,).toContain("extension-editor-save",);
  });

  test("escapes characterId inside rich-extension-editor section", () => {
    const html = buildEditFormHtml({ ...BASE, characterId: "evil'); alert(1); ('", },);
    expect(html,).toContain("characterExtensionEditorFactory('evil&#x27;); alert(1); (&#x27;', undefined,)",);
    expect(html,).not.toContain("characterExtensionEditorFactory('evil'); alert(1); ('', undefined,)",);
  });

  test("renders growth section with server seed values", () => {
    const html = buildEditFormHtml({ ...BASE, growthMode: "static", arcStage: "crisis", arcDescription: "The fall", },);
    expect(html,).toContain("character-growth-section",);
    expect(html,).toContain("characterGrowthEditor({",);
    expect(html,).toContain("initialMode: 'static'",);
    expect(html,).toContain('<option value="crisis" selected>',);
    expect(html,).toContain("The fall",);
    expect(html,).toContain("contentVersion: 4",);
  });

  test("escapes arc description in growth section", () => {
    const html = buildEditFormHtml({ ...BASE, arcDescription: "a'); alert(1); ('", },);
    expect(html,).toContain("a&#x27;); alert(1); (&#x27;",);
    expect(html,).not.toContain("a'); alert(1); ('",);
  });
});
