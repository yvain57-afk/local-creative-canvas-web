---
name: cowart-image-edit
description: Edit explicitly identified Local Creative Canvas images from user annotations, binding the clean native-resolution parent and preserving original shapes and annotations.
---

# Local Creative image editing

Use only the tools belonging to `local-creative-canvas-plugin`, scoped to the user's active project. Official Cowart is a separate plugin. Never silently switch to it or to an API billing channel.

## Fixed input before generation

1. Interpret the user-supplied annotations as the edit brief. Do not scan other canvas objects to invent intent.
2. Resolve the specifically identified image. If ambiguous, ask which image; do not fall back to stale selection.
3. Call `bind_local_creative_edit_source` with that image's `sourceShapeId`. Inspect the returned clean original at `assetPath`, not a scaled or marked-up screenshot. Reading this explicit original before generation is required and is not a canvas-wide scan.
4. Preserve the returned `source` object: sourceShapeId, sourceAssetId, parentVersionId, baselineVersionId, contentSha256, originalWidth and originalHeight. A placement anchor does not identify the source.
5. Use the current bound parent as the edit input; the baseline checks drift. Do not restart every edit from the first version and discard previously accepted changes. Respect crop/flip/rotation when interpreting screenshot coordinates; uncertain region alignment must be confirmed before precise composition.

## Task and authorization

Reuse the run supplied by the widget; read it with `read_local_creative_workflow`. Otherwise create a direct run through `create_local_creative_direct_run` with intent `edit_image` and the fixed source. `plan` is analysis only. `produce` requires the user's bounded native authorization. Maximum count is not permission for additional paid retries.

Use the built-in image generation flow only when generation is requested. Pass the clean original as the image input and annotations as instructions/reference. Keep original dimensions/aspect in the prompt, but never promise a tool-enforced size when the actual tool does not expose that parameter.

Accept only the exact output file or image payload returned by this generation call, and inspect it. Do not select the latest file by mtime or scan unrelated session histories. If the tool exposes no retrievable artifact, report that limitation rather than inserting a stale result.

## Ordinary versus precise editing

- Ordinary AI editing may drift outside the intended region. Compare the actual parent and result and disclose visible drift. Do not call sharpening recovery of lost original detail.
- Precise editing is local composition: use `compose_local_creative_image_region` with a same-size aligned 8-bit PNG candidate and a parent-native pixel rectangle or alpha-mask PNG. The mask's alpha is the full allowed region; feathering contracts inward. Include necessary shadows/reflections in the allowed region. Never auto-scale a candidate. Confirm alignment explicitly. ICC/HDR/16-bit inputs are unsupported; preserve the original and request an explicit converted copy.
- The composer verifies decoded RGBA equality outside the allowed region and creates a new version. It does not generate images, restore hidden detail, extract PSD layers, or automatically perform perspective registration.

## Delivery

Insert ordinary results with `insert_cowart_image` (or `insert_local_creative_image_batch` for an authorized series), using:

```json
{
  "projectDir": "/absolute/project",
  "imagePath": "/exact/current-tool-output.png",
  "taskId": "<existing production run id>",
  "operationId": "<run id>:attempt-1",
  "intent": "edit_image",
  "source": "<the complete bound source object, not a string>",
  "originSessionId": "<widget session if provided>",
  "placement": "right"
}
```

The source object above must be an actual JSON object. Preserve the same operationId and all semantic parameters for save retries. A changed request is a new operation, not a retry. `replaceAiImageHolder:false` is NOT a safe edit mode: it fills a frame. `edit_image` bypasses both holder replacement and filling. Keep all originals, annotations, old assets and previous versions.

Check persistenceState and actual shapeIds/assetIds/files/native dimensions/hash/revision. `verified` means saved; it does not mean shown or adopted. If result_pending, retry verification/save with the same ID, never regeneration. If focus_failed, call `request_local_creative_delivery_focus`; do not generate or insert again. Only the renderer can acknowledge decoded images inside the viewport. Report native display as unverified if no renderer acknowledgment exists. Complete the workflow with its actual saved shapeIds; pending display must not occupy the generation slot indefinitely.
