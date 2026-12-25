export default async (view, { wait, until, log }) => {
  await until(() => view.state === "ready" || view.state === "error", 12000);
  view.gallery = true;
  view.appearance = "light";
  view.changed();
  await wait(350);
  log("gallery light");
};
