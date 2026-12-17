// So kết quả pipeline chạy thật với kết luận của owner trong group candidate.
// usage: npm run candidate -- --chat oc_xxx [--list] [--only om_a,om_b] [--limit 3] [--no-compare]
// Kết quả chạy được ghi ra file trước khi đọc kết luận để so. Mặc định ghi vào .agent-serve/candidate (đã gitignore: có nội dung khách).
const { tsImport } = await import("tsx/esm/api");
const { runCandidateCli } = await tsImport("../bot/lib/candidate/cli.ts", import.meta.url);
try {
  process.exit(await runCandidateCli(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
