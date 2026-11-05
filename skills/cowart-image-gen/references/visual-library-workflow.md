# 风格库与系列批量工作流

Use this workflow only when the request needs visual-style selection, a reusable product reference, or a related image series. The Local Creative Canvas stores and compares results; Codex and the available generation skill still perform analysis and model calls.

## Select and compile the visual direction

1. When a saved product is named or the current request includes reusable product images, call `list_local_creative_product_masters` and then `get_local_creative_product_master`. Lock the selected variant's reference images and `preserveFeatures` before describing style.
2. If `$visual-prompt-library` is available, use it to recommend or compile one independently rewritten recipe. Supply the business goal, subject, reference assets, target tool, and requested ratio. Use `production` for a finished single product visual, `campaign` for a related series, and `draft` only for fast direction tests.
3. Choose one primary visual mechanism and at most one secondary mechanism. For a product, identity preservation overrides style effects: do not alter its silhouette, controls, materials, logo, labels, color variant, or other saved features merely to imitate a preview.
4. Do not copy an unlicensed long prompt. For a licensed recipe, preserve its recipe id, source URL, license, and required attribution in the batch metadata. The compiled prompt must describe the current product and business goal rather than reproduce the source example.
5. If `$visual-prompt-library` is unavailable, continue with the user's supplied visual direction or an independently written prompt. Do not invent a library recipe id or attribution; omit `visualRecipe` from the batch call.

## Generate and insert a series

- Generate every requested bitmap before changing the canvas. Resolve and visually inspect the exact local output file for each result.
- Keep product identity, brand colors, title hierarchy, aspect ratio, and camera language consistent across the series. Vary only the approved composition, scene, or mechanism expression.
- For two or more related results, call `insert_local_creative_image_batch` once after all files are valid. Do not make repeated `insert_cowart_image` calls for a series. The batch tool owns asset copying, layout, rollback, metadata, and automatic focus.
- Put the full shared compiled prompt in `arguments.prompt`; use each image entry's optional `prompt` only when that result differs. Record the requested target tool and the exact model when known.
- Omit optional fields whose values are genuinely unknown instead of saving placeholders. The placeholder values below show the contract, not literal call values.

<!-- batch-contract:start -->
```json
{
  "tool": "insert_local_creative_image_batch",
  "arguments": {
    "projectDir": "<active project directory>",
    "images": [
      {
        "imagePath": "<absolute generated image path>",
        "altText": "<short result description>",
        "prompt": "<optional per-image variation prompt>"
      }
    ],
    "batchTitle": "<human-readable series title>",
    "productMasterId": "<saved product master id>",
    "variantId": "<saved product variant id>",
    "prompt": "<full independently compiled shared prompt>",
    "visualRecipe": {
      "id": "<source-qualified recipe id>",
      "name": "<visual style name>",
      "family": "<task family>",
      "primaryMechanism": "<primary visual mechanism>",
      "secondaryMechanism": "<optional secondary mechanism>",
      "strength": "<draft, production, or campaign>",
      "sourceUrl": "<original recipe URL>",
      "license": "<recipe license>",
      "attribution": "<required attribution>"
    },
    "generation": {
      "targetTool": "<GPT-Image, Nano Banana, or requested tool>",
      "model": "<exact model name when known>"
    }
  }
}
```
<!-- batch-contract:end -->

After insertion, report the batch id, product variant, selected visual mechanism, model, image count, and whether automatic focus succeeded. Do not claim that the style library itself generated the images.
