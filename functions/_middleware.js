export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.hostname === "animedy.pages.dev") {
    url.hostname = "anime.villarias.dev";
    return Response.redirect(url.toString(), 301);
  }
  return context.next();
}
