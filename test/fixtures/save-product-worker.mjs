import { saveProductMaster } from "../../mcp/lib/project-library.mjs";

const [projectDir, rawIndex] = process.argv.slice(2);
const index = Number.parseInt(rawIndex, 10);
const id = `worker-product-${String(index).padStart(2, "0")}`;

await saveProductMaster(
  { projectDir, now: `2026-08-20T09:00:${String(index).padStart(2, "0")}.000Z` },
  {
    id,
    name: `Worker Product ${index}`,
    defaultVariantId: "default",
    variants: [
      {
        id: "default",
        name: "Default",
        references: [
          {
            id: "front",
            path: `product-masters/${id}/assets/front.png`,
            role: "subject",
            strength: "strict",
          },
        ],
      },
    ],
  },
);
