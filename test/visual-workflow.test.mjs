import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the archived visual-library contract remains compatible with historical batches", async () => {
  const reference = await readFile(
    join(root, "skills/cowart-image-gen/references/visual-library-workflow.md"), "utf8",
  );
  const contractSource = reference.match(
    /<!-- batch-contract:start -->\s*```json\s*([\s\S]*?)\s*```\s*<!-- batch-contract:end -->/u,
  )?.[1];
  assert.ok(contractSource, "visual workflow must contain one machine-checkable batch contract");
  const contract = JSON.parse(contractSource);

  assert.equal(contract.tool, "insert_local_creative_image_batch");
  assert.deepEqual(
    Object.keys(contract.arguments.visualRecipe).sort(),
    [
      "attribution",
      "family",
      "id",
      "license",
      "name",
      "primaryMechanism",
      "secondaryMechanism",
      "sourceUrl",
      "strength",
    ],
  );
  assert.deepEqual(Object.keys(contract.arguments.generation).sort(), ["model", "targetTool"]);
  assert.equal(contract.arguments.productMasterId, "<saved product master id>");
  assert.equal(contract.arguments.variantId, "<saved product variant id>");
});
