import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// A native tool and custom delivery, independent of the shell and any listener package.
export function jobProvider(pi, manager) {
  pi.events.on("pi:background-jobs", ({ sessionId, event, add }) => {
    if (sessionId !== manager.getSessionId()) return;
    if (event.type === "tool_execution_end" && event.toolName === "goal_job" && !event.isError) {
      const job = event.result.details;
      if (job.status === "submitted") add("test", job.id);
    } else if (event.type === "message_start" && event.message.customType === "job-finished") {
      const job = event.message.details;
      if (job?.sessionId === sessionId) add("test", job.id);
    }
  });
}

export function checkLimit(t, limit) {
  const previous = process.env.PI_GOAL_MAX_CHECKS;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_GOAL_MAX_CHECKS;
    else process.env.PI_GOAL_MAX_CHECKS = previous;
  });
  if (limit === undefined) delete process.env.PI_GOAL_MAX_CHECKS;
  else process.env.PI_GOAL_MAX_CHECKS = String(limit);
}

export async function open(cwd, paths, factories = [], { manager = SessionManager.inMemory(cwd), fake, tools = ["read", "write", "edit", "goal_*"] } = {}) {
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
    noThemes: true, noContextFiles: true, extensionFactories: factories, additionalExtensionPaths: paths,
  });
  await resourceLoader.reload();
  const { errors } = resourceLoader.getExtensions();
  if (errors.length) throw new Error(JSON.stringify(errors));
  const modelRuntime = await ModelRuntime.create(fake ? {authPath: cwd + "/auth.json", modelsPath: null, refreshOnCreate: false} : {});
  if (fake) {
    await modelRuntime.setRuntimeApiKey("openai", "test");
    modelRuntime.streamSimple = fake.streamSimple;
  }
  const model = fake ? modelRuntime.getModel("openai", "gpt-4o") : modelRuntime.getModel("openai-codex", process.env.GOAL_MODEL ?? "gpt-6-luna");
  if (!model) throw new Error("Missing evaluation model");
  const { session } = await createAgentSession({
    cwd, modelRuntime, model, thinkingLevel: "low", resourceLoader, settingsManager,
    sessionManager: manager, tools,
  });
  await session.bindExtensions({ onError: error => console.error(error) });
  return session;
}
