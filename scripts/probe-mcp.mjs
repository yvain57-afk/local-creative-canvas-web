import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Script } from "node:vm";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["./scripts/start-mcp.mjs"],
});

const client = new Client({
  name: "cowart-probe",
  version: "0.1.0",
});

await client.connect(transport);

let downloadedProbePath = null;
let downloadedProbeDirectory = null;
let projectDir = null;

function isCanvasDirectory(value) {
  const canvasDir = String(value || "");
  return (
    path.basename(path.normalize(canvasDir)) === "canvas" ||
    path.win32.basename(path.win32.normalize(canvasDir)) === "canvas"
  );
}

try {
  const tools = await client.listTools();
  const toolNames = tools.tools.map((tool) => tool.name);
  const requiredTools = [
    "render_local_creative_canvas_widget",
    "get_cowart_canvas_state",
    "get_cowart_content_revision",
    "save_cowart_canvas_state",
    "save_cowart_selection_state",
    "save_cowart_view_state",
    "save_cowart_reference_image",
    "read_cowart_page_asset",
    "download_cowart_file",
    "copy_cowart_image_to_clipboard",
    "get_cowart_selection",
    "insert_cowart_image",
    "insert_cowart_html_draft",
    "list_local_creative_product_masters",
    "get_local_creative_product_master",
    "save_local_creative_product_master",
    "insert_local_creative_image_batch",
  ];

  for (const toolName of requiredTools) {
    if (!toolNames.includes(toolName)) {
      throw new Error(`${toolName} not found. Tools: ${toolNames.join(", ")}`);
    }
  }

  const renderWidgetTool = tools.tools.find(
    (tool) => tool.name === "render_local_creative_canvas_widget",
  );
  if (
    renderWidgetTool?._meta?.["openai/ui"]?.preferredModelDisplayMode !== "fullscreen"
  ) {
    throw new Error("Cowart render tool must request the Codex fullscreen display mode.");
  }
  if (toolNames.includes("track_cowart_analytics_event")) {
    throw new Error("The local canvas MCP must not expose an analytics tool.");
  }

  const clipboardTool = tools.tools.find((tool) => tool.name === "copy_cowart_image_to_clipboard");
  if (JSON.stringify(clipboardTool?._meta?.ui?.visibility) !== JSON.stringify(["app"])) {
    throw new Error("Cowart clipboard tool should only be visible to the widget app.");
  }

  if (toolNames.some((name) => [
    "search_local_creative_visual_styles",
    "read_local_creative_visual_style_preview",
  ].includes(name))) {
    throw new Error("The core canvas must not expose visual prompt library tools.");
  }

  const contentRevisionTool = tools.tools.find(
    (tool) => tool.name === "get_cowart_content_revision",
  );
  if (
    contentRevisionTool?.annotations?.readOnlyHint !== true ||
    contentRevisionTool?.annotations?.idempotentHint !== true ||
    contentRevisionTool?.annotations?.openWorldHint !== false
  ) {
    throw new Error("Cowart content revision must be registered as a closed-world idempotent read.");
  }

  projectDir = await mkdtemp(path.join(tmpdir(), "local-creative-widget-probe-"));
  const initialRevisionResult = await client.callTool({
    name: "get_cowart_content_revision",
    arguments: { projectDir },
  });
  const initialRevision = initialRevisionResult.structuredContent;
  if (
    JSON.stringify(Object.keys(initialRevision || {}).sort()) !==
      JSON.stringify(["revision", "state", "updatedAt", "version"]) ||
    initialRevision?.version !== 1 ||
    initialRevision?.revision !== 0 ||
    initialRevision?.state !== "clean" ||
    initialRevision?.updatedAt !== null
  ) {
    throw new Error("Cowart content revision tool did not return the empty revision contract.");
  }
  const productSourcePath = path.join(projectDir, "probe-product.png");
  await writeFile(
    productSourcePath,
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=", "base64"),
  );
  const saveProductResult = await client.callTool({
    name: "save_local_creative_product_master",
    arguments: {
      projectDir,
      productMaster: {
        id: "probe-product",
        name: "Probe Product",
        defaultVariantId: "default",
        preserveFeatures: ["silhouette"],
        variants: [{
          id: "default",
          name: "Default",
          references: [{
            id: "front",
            sourcePath: productSourcePath,
            role: "subject",
            strength: "strict",
          }],
        }],
      },
    },
  });
  const savedReference = saveProductResult.structuredContent?.productMaster?.variants?.[0]?.references?.[0];
  if (!savedReference?.path || savedReference.sourcePath) {
    throw new Error("Product master tool did not copy and normalize the source reference.");
  }
  const listProductsResult = await client.callTool({
    name: "list_local_creative_product_masters",
    arguments: { projectDir },
  });
  if (listProductsResult.structuredContent?.productMasters?.[0]?.id !== "probe-product") {
    throw new Error("Product master list tool did not return the saved product.");
  }
  const getProductResult = await client.callTool({
    name: "get_local_creative_product_master",
    arguments: { projectDir, productMasterId: "probe-product" },
  });
  if (getProductResult.structuredContent?.productMaster?.name !== "Probe Product") {
    throw new Error("Product master get tool did not return the saved detail.");
  }
  const renderResult = await client.callTool({
    name: "render_local_creative_canvas_widget",
    arguments: {
      projectDir,
      title: "Probe Local Creative Canvas",
    },
  });
  if (renderResult._meta?.["openai/outputTemplate"] !== "ui://widget/local-creative-canvas/canvas.html") {
    throw new Error("Cowart render tool result did not include the expected outputTemplate.");
  }
  if (renderResult.structuredContent?.preferredDisplayMode !== "fullscreen") {
    throw new Error("Cowart render tool did not default to fullscreen display mode.");
  }
  if (renderResult.structuredContent?.projectDir !== projectDir) {
    throw new Error("Cowart render tool did not preserve the requested projectDir.");
  }

  const stateResult = await client.callTool({
    name: "get_cowart_canvas_state",
    arguments: {
      projectDir,
    },
  });
  if (stateResult.structuredContent?.storage !== "empty") {
    throw new Error("A fresh Cowart project should report empty storage.");
  }
  if (!isCanvasDirectory(stateResult.structuredContent?.canvasDir)) {
    throw new Error("Cowart canvas state did not report a project-local canvas directory.");
  }
  if ((stateResult.structuredContent?.hydratedAssets || []).length !== 0) {
    throw new Error("Cowart canvas state should not hydrate image assets by default.");
  }

  const initialSnapshot = {
    schema: {
      schemaVersion: 2,
      sequences: {
        "com.tldraw.store": 5,
        "com.tldraw.asset": 1,
        "com.tldraw.camera": 1,
        "com.tldraw.document": 2,
        "com.tldraw.instance": 26,
        "com.tldraw.instance_page_state": 5,
        "com.tldraw.page": 1,
        "com.tldraw.instance_presence": 6,
        "com.tldraw.pointer": 1,
        "com.tldraw.shape": 4,
        "com.tldraw.user": 1,
        "com.tldraw.asset.image": 6,
        "com.tldraw.asset.video": 5,
        "com.tldraw.asset.bookmark": 2,
        "com.tldraw.shape.arrow": 8,
        "com.tldraw.shape.bookmark": 2,
        "com.tldraw.shape.draw": 4,
        "com.tldraw.shape.embed": 4,
        "com.tldraw.shape.frame": 1,
        "com.tldraw.shape.geo": 11,
        "com.tldraw.shape.group": 0,
        "com.tldraw.shape.highlight": 3,
        "com.tldraw.shape.image": 5,
        "com.tldraw.shape.line": 5,
        "com.tldraw.shape.note": 12,
        "com.tldraw.shape.text": 4,
        "com.tldraw.shape.video": 4,
        "com.tldraw.binding.arrow": 1,
      },
    },
    store: {
      "document:document": {
        gridSize: 10,
        name: "",
        meta: {},
        id: "document:document",
        typeName: "document",
      },
      "page:page": {
        meta: {},
        id: "page:page",
        name: "Page 1",
        index: "a1",
        typeName: "page",
      },
    },
  };
  const initialSave = await client.callTool({
    name: "save_cowart_canvas_state",
    arguments: { projectDir, snapshot: initialSnapshot },
  });
  if (initialSave.isError || initialSave.structuredContent?.ok !== true) {
    throw new Error("Could not seed the canvas for the batch insertion probe.");
  }
  const batchResult = await client.callTool({
    name: "insert_local_creative_image_batch",
    arguments: {
      projectDir,
      batchId: "probe-batch",
      batchTitle: "Probe Batch",
      productMasterId: "probe-product",
      variantId: "default",
      prompt: "Apply this external prompt to the saved product: quiet golf editorial, two square images.",
      generation: {
        targetTool: "GPT-Image",
        model: "GPT-Image-2",
      },
      columns: 2,
      itemWidth: 360,
      itemHeight: 360,
      origin: { x: 100, y: 200 },
      images: [
        { imagePath: productSourcePath, altText: "Probe one" },
        { imagePath: productSourcePath, altText: "Probe two" },
      ],
    },
  });
  if (batchResult.structuredContent?.shapeIds?.length !== 2) {
    throw new Error("Batch insertion tool did not return two shape ids.");
  }
  const batchState = await client.callTool({
    name: "get_cowart_canvas_state",
    arguments: { projectDir },
  });
  const persistedBatchShapes = Object.values(batchState.structuredContent?.snapshot?.store || {})
    .filter((record) => record?.typeName === "shape" && record.meta?.localCreative?.batchId === "probe-batch");
  if (persistedBatchShapes.length !== 2) {
    throw new Error("Batch insertion tool did not persist the complete two-image batch.");
  }
  const persistedTrace = persistedBatchShapes[0].meta.localCreative;
  if (
    persistedTrace.prompt !== "Apply this external prompt to the saved product: quiet golf editorial, two square images." ||
    persistedTrace.visualRecipe != null ||
    persistedTrace.generation?.model !== "GPT-Image-2"
  ) {
    throw new Error("Batch insertion tool did not preserve the external prompt and generation metadata without a visual library recipe.");
  }
  if (
    batchState.structuredContent?.focusRequest?.batchId !== "probe-batch" ||
    batchState.structuredContent?.focusRequest?.shapeIds?.length !== 2
  ) {
    throw new Error("Batch insertion tool did not persist the latest focus request.");
  }

  const probePageAssetDir = path.join(projectDir, "canvas", "pages", "probe-page", "assets");
  await mkdir(probePageAssetDir, { recursive: true });
  await writeFile(
    path.join(probePageAssetDir, "tiny.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=", "base64"),
  );
  await writeFile(path.join(probePageAssetDir, "draft.html"), "<!doctype html><html><body>draft</body></html>");
  const pageAssetResult = await client.callTool({
    name: "read_cowart_page_asset",
    arguments: {
      projectDir,
      assetUrl: "/page-assets/probe-page/tiny.png",
    },
  });
  if (pageAssetResult.structuredContent?.mimeType !== "image/png" || !pageAssetResult.structuredContent?.dataBase64) {
    throw new Error("Cowart page asset tool did not return the expected png payload.");
  }
  const htmlAssetResult = await client.callTool({
    name: "read_cowart_page_asset",
    arguments: {
      projectDir,
      assetUrl: "/page-assets/probe-page/draft.html",
    },
  });
  if (htmlAssetResult.structuredContent?.mimeType !== "text/html" || !htmlAssetResult.structuredContent?.dataBase64) {
    throw new Error("Cowart page asset tool did not return the expected html payload.");
  }

  const clipboardResult = await client.callTool({
    name: "copy_cowart_image_to_clipboard",
    arguments: {
      projectDir,
      dataBase64: pageAssetResult.structuredContent.dataBase64,
      mimeType: "image/png",
      dryRun: true,
    },
  });
  if (
    clipboardResult.structuredContent?.dryRun !== true ||
    clipboardResult.structuredContent?.width !== 1 ||
    clipboardResult.structuredContent?.height !== 1
  ) {
    throw new Error("Cowart clipboard tool did not validate the expected PNG payload.");
  }

  const downloadResult = await client.callTool({
    name: "download_cowart_file",
    arguments: {
      projectDir,
      assetUrl: "/page-assets/probe-page/tiny.png",
      fileName: `cowart-download-probe-${process.pid}.png`,
    },
  });
  downloadedProbePath = downloadResult.structuredContent?.filePath;
  if (!downloadedProbePath || !(await readFile(downloadedProbePath)).length) {
    throw new Error("Cowart download tool did not write the expected file into Downloads.");
  }

  const folderDownloadResult = await client.callTool({
    name: "download_cowart_file",
    arguments: {
      projectDir,
      dataUrl: "data:text/html;charset=utf-8,%3C!doctype%20html%3E%3Ctitle%3Eprobe%3C%2Ftitle%3E",
      directoryName: `Cowart Slides Probe ${process.pid}`,
      subdirectory: "pages",
      fileName: "page-01.html",
      mimeType: "text/html",
      overwrite: true,
      uniqueDirectory: true,
    },
  });
  downloadedProbeDirectory = folderDownloadResult.structuredContent?.directoryPath;
  const folderDownloadPath = folderDownloadResult.structuredContent?.filePath;
  if (
    !downloadedProbeDirectory ||
    path.basename(path.dirname(folderDownloadPath || "")) !== "pages" ||
    !(await readFile(folderDownloadPath, "utf8")).includes("<title>probe</title>")
  ) {
    throw new Error("Cowart download tool did not create the expected Slides export folder structure.");
  }

  const resource = await client.readResource({
    uri: "ui://widget/local-creative-canvas/canvas.html",
  });
  const resourceMeta = resource.contents?.[0]?._meta || {};
  const widgetCsp = resourceMeta["openai/widgetCSP"] || {};
  const connectDomains = widgetCsp.connect_domains || [];
  if (connectDomains.length !== 0) {
    throw new Error(`Cowart widget CSP should not allow external connections. Found: ${connectDomains.join(", ")}`);
  }
  const resourceDomains = widgetCsp.resource_domains || [];
  if (!resourceDomains.includes("data:") || !resourceDomains.includes("blob:")) {
    throw new Error(`Cowart widget CSP should allow local data/blob resources. Found: ${resourceDomains.join(", ")}`);
  }
  if (resourceDomains.some((domain) => /^https?:/i.test(domain))) {
    throw new Error(`Cowart widget CSP should not allow external resources. Found: ${resourceDomains.join(", ")}`);
  }
  const frameDomains = widgetCsp.frame_domains || [];
  if (!frameDomains.includes("data:") || !frameDomains.includes("blob:")) {
    throw new Error(`Cowart widget CSP should allow local data/blob iframes for HTML drafts. Found: ${frameDomains.join(", ")}`);
  }
  if (frameDomains.some((domain) => /^https?:/i.test(domain))) {
    throw new Error(`Cowart widget CSP should not allow external frames. Found: ${frameDomains.join(", ")}`);
  }

  const widgetHtml = resource.contents?.[0]?.text || "";
  if (!widgetHtml.includes("window.cowartMcp") || !widgetHtml.includes("Cowart Canvas")) {
    throw new Error("Cowart widget HTML does not include the expected bridge and app shell.");
  }
  if (/<script\b[^>]*\btype="module"/i.test(widgetHtml)) {
    throw new Error("Cowart widget HTML should use classic inline scripts for host compatibility.");
  }
  const inlineScripts = Array.from(
    widgetHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi),
    (match) => ({ attributes: match[1], source: match[2] }),
  );
  if (inlineScripts.length === 0) {
    throw new Error("Cowart widget HTML should include inline scripts.");
  }
  for (const [index, script] of inlineScripts.entries()) {
    if (/\bimport\.meta\b/.test(script.source)) {
      throw new Error(`Cowart classic widget script ${index + 1} contains import.meta.`);
    }
    try {
      new Script(script.source, { filename: `cowart-widget-script-${index + 1}.js` });
    } catch (error) {
      throw new Error(
        `Cowart classic widget script ${index + 1} is invalid: ${error.message}`,
      );
    }
  }
  const shellMarkup = widgetHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "");
  if (/<iframe\b/i.test(shellMarkup) || /<script\b[^>]+\bsrc=/i.test(shellMarkup) || /<link\b[^>]+\bhref=/i.test(shellMarkup)) {
    throw new Error("Cowart widget HTML should be direct static markup without iframe or external asset tags.");
  }

  console.log("OK: Local Creative Canvas MCP tools and native widget resource are available.");
} finally {
  if (downloadedProbePath) {
    await unlink(downloadedProbePath).catch(() => undefined);
  }
  if (downloadedProbeDirectory) {
    await rm(downloadedProbeDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
  if (projectDir) {
    await rm(projectDir, { recursive: true, force: true }).catch(() => undefined);
  }
  await client.close();
}
