// Cổng terminal cho luồng Phase 2: nghe Lark (user token) -> batch -> triage -> incident.
// usage:
//   npm run listen -- --list                      xem nhóm có thể theo dõi
//   npm run listen -- --chat oc_xxx               theo dõi và chạy liên tục
//   npm run listen -- --chat oc_xxx --once        một chu kỳ rồi thoát
// Đặt LARK_RELAY_POLL_MS=60000 để poll mỗi phút (mặc định 30 phút, thấp nhất 5000).
const { tsImport } = await import("tsx/esm/api");
const { parseGateArgs, runGate } = await tsImport("../bot/lib/terminal-gate.ts", import.meta.url);

let options;
try {
  options = parseGateArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
process.exit(await runGate(options));
