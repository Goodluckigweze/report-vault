// Real Box path on a Fly Sprite.
// The Sprites connector holds the Box OAuth credential in the Fly gateway.
// Agent code calls connector tools only. No Box token is read, stored or printed here.
// Tool names verified in Fly dashboard connector setup: box_search_files,
// box_list_files, box_read_file, box_write_file, box_create_folder.
//
// On Sprite, an MCP/tool host injects callTool(name, args). Locally it is absent,
// so the app stays in clearly labelled demo mode and never fakes a live Box write.
export function boxMode(env = {}) {
  return env.REPORT_VAULT_BOX_CONNECTOR === "sprites" ? "sprites-connector" : "demo";
}
export async function fileToBox(callTool, doc) {
  if (typeof callTool !== "function") {
    return { ok: false, mode: "demo", reason: "Box connector tool host not present. Local demo filing only." };
  }
  const folder = `Report Vault/${doc.folder}`;
  await callTool("box_create_folder", { name: folder }).catch(() => null);
  const written = await callTool("box_write_file", {
    folder,
    name: `${doc.fingerprint}-${doc.title}.txt`,
    content: doc.text,
  });
  return { ok: true, mode: "sprites-connector", folder, written };
}
export async function searchBox(callTool, query) {
  if (typeof callTool !== "function") return { ok: false, mode: "demo", results: [] };
  const results = await callTool("box_search_files", { query });
  return { ok: true, mode: "sprites-connector", results };
}
