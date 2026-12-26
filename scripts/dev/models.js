export default async function models(view, { until, log, shot }) {
  const selected = view.sessions.find(x => x.provider === "cursor" && x.title === "React Herdr Performance");
  if (!selected) throw Error("Cursor fixture missing");
  view.selectAgent("cursor", view.viewCx);
  view.selectSession(selected, view.viewCx);
  if (!await until(() => !view.previewLoading && view.items.length && view.models.length, 20000)) throw Error(view.modelsError || view.error || "Preview or catalog missing");
  const count = view.items.length;
  const model = view.models[0];
  view.modelMenuOpen = true;
  view.changed();
  await shot("menu");
  view.setControl("set_model", { modelId: model.id }, view.viewCx);
  if (!await until(() => view.modelId === model.id, 3000)) throw Error(view.error || "Model not selected");
  const live = await view.request("session.list");
  if (live.sessions.length) throw Error("Selecting a model launched an agent");
  log(`Preview: ${count} records. Models: ${view.models.length}. Selection applied, no agent started.`);
}
