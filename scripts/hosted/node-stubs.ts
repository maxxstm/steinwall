// The hosted checks work on pasted text only. The scanner imports node:fs/os/path for its directory
// scans; in the browser and in the Worker those calls must simply fail (readJson then uses its fallback).
const no = (): never => { throw new Error("no file system"); };
export { no as appendFileSync, no as mkdirSync, no as readFileSync, no as renameSync, no as rmSync, no as statSync, no as writeFileSync, no as readdirSync, no as existsSync };
export const homedir = () => "/home/user";
export const join = (...parts: string[]) => parts.join("/").replace(/\/+/g, "/");
export const basename = (p: string) => p.split(/[\\/]/).pop() ?? "";
export const extname = (p: string) => /[^.]\.[^.]*$/.test(basename(p)) ? `.${basename(p).split(".").pop()}` : "";
export const dirname = (p: string) => p.split("/").slice(0, -1).join("/") || ".";
export const relative = (_from: string, to: string) => to;
