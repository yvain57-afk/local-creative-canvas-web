import { z } from 'zod';
import { graphSchema, runPatchSchema } from '../../src/workflows/workflow.js';
import { readDesignWorkflow, saveDesignWorkflow, createDesignRun, updateDesignRun, createRunSchema, createDirectCreativeRun, directRunSchema } from './design-workflow.mjs';

export function registerDesignWorkflowTools(server, projectArgsSchema) {
  const tool = (name, description, schema, readOnly, handler, appOnly = false) => server.registerTool(name, {
    title: name.replaceAll('_', ' '), description,
    inputSchema: { ...projectArgsSchema, ...schema },
    annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false },
    _meta: { ui: { visibility: appOnly ? ['app'] : ['app', 'model'] }, 'openai/widgetAccessible': true },
  }, async (args) => {
    try {
      const result = await handler(args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
  });
  tool('read_local_creative_workflow', 'Read the saved design graph and immutable run briefs before doing design work. A prepared/submitted run has NOT finished. Respect plan-only and selected-concept production boundaries.', {}, true, readDesignWorkflow);
  tool('save_local_creative_workflow', 'Save the node graph using optimistic revision checking; preserves all execution history.', { graph: graphSchema.describe('Node graph draft'), expectedRevision: z.number().int().nonnegative().describe('Last read graph revision') }, false, a => saveDesignWorkflow(a, a.graph, a.expectedRevision), true);
  tool('create_local_creative_direct_run', 'Bind a direct chat, external prompt, or annotation brief to the existing workflow runs. No five-node editing or extra concept choice required. Never invokes a model; production needs explicit bounded native authorization.', directRunSchema.shape, false, a => createDirectCreativeRun(a, a));
  tool('create_local_creative_workflow_run', 'Create a frozen task brief. Does not generate images or invoke a model. Production requires a selected concept from an unchanged planning run.', createRunSchema.shape, false, a => createDesignRun(a, a), true);
  tool('update_local_creative_workflow_run', 'Report actual progress for an existing design run. Plan-only work ends with awaiting_approval and concepts. Production ends with complete and actual saved shapeIds. Never report successful delivery before inserting and inspecting the work. A failed marker does not cancel an already running external model.', { runId: z.string().min(1).max(100).describe('Run ID from read_local_creative_workflow'), patch: runPatchSchema.describe('Real progress, design concepts, or verified delivery') }, false, a => updateDesignRun(a, a.runId, a.patch));
}
