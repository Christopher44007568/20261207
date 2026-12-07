import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run("go", ["test", "./..."]);
const testFiles = readdirSync("tests")
  .filter((name) => name.endsWith(".test.js"))
  .map((name) => `tests/${name}`);
run(process.execPath, ["--test", ...testFiles]);
