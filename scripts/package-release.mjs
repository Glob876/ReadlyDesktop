import { cp, mkdir, writeFile, chmod, rm, readFile, access } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pack, desktopEntry } from "./pack.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.platform;
const arch = process.arch;
const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const version = (process.env.READLY_RELEASE_VERSION || metadata.version).replace(/^v/, "");
const artifacts = path.join(root, "release", "artifacts");

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: root, stdio: "inherit", ...options });
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function debianVersion(value) {
  return value.replace(/-([A-Za-z])/g, "~$1");
}

function debianArch(value) {
  return { x64: "amd64", arm64: "arm64" }[value] || value;
}

async function writeDeb(packed, destination) {
  const stage = path.join(root, "release", ".deb-stage");
  await rm(stage, { recursive: true, force: true });
  const lib = path.join(stage, "usr/lib/readly");
  await mkdir(path.join(stage, "DEBIAN"), { recursive: true });
  await mkdir(path.dirname(lib), { recursive: true });
  await cp(packed, lib, { recursive: true, verbatimSymlinks: true });
  await mkdir(path.join(stage, "usr/bin"), { recursive: true });
  await writeFile(path.join(stage, "usr/bin/readly"), '#!/bin/sh\nexec /usr/lib/readly/Readly "$@"\n', { mode: 0o755 });
  const applications = path.join(stage, "usr/share/applications");
  await mkdir(applications, { recursive: true });
  await writeFile(path.join(applications, "readly-desktop.desktop"), desktopEntry("/usr/bin/readly", "/usr/share/icons/hicolor/256x256/apps/readly.png"));
  const icons = path.join(stage, "usr/share/icons/hicolor/256x256/apps");
  await mkdir(icons, { recursive: true });
  await cp(path.join(root, "assets/icon.png"), path.join(icons, "readly.png"));
  await writeFile(path.join(stage, "DEBIAN/control"), [
    "Package: readly",
    `Version: ${debianVersion(version)}`,
    `Architecture: ${debianArch(arch)}`,
    "Maintainer: Readly",
    "Section: education",
    "Priority: optional",
    "Depends: libgtk-3-0, libnss3, libxss1, libasound2t64 | libasound2",
    "Description: Readly — приложение для заучивания стихотворений",
    "",
  ].join("\n"));
  run("dpkg-deb", ["--build", "--root-owner-group", stage, destination]);
  await rm(stage, { recursive: true, force: true });
}

async function writeAppImage(packed, destination) {
  const appDir = path.join(root, "release", "Readly.AppDir");
  await rm(appDir, { recursive: true, force: true });
  await mkdir(path.join(appDir, "usr/lib"), { recursive: true });
  await cp(packed, path.join(appDir, "usr/lib/readly"), { recursive: true, verbatimSymlinks: true });
  await writeFile(path.join(appDir, "AppRun"), '#!/bin/sh\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/usr/lib/readly/Readly" "$@"\n', { mode: 0o755 });
  await writeFile(path.join(appDir, "readly-desktop.desktop"), desktopEntry("readly", "readly"));
  await cp(path.join(root, "assets/icon.png"), path.join(appDir, "readly.png"));
  const tool = process.env.APPIMAGETOOL || "appimagetool";
  if (!await exists(tool) && tool !== "appimagetool") throw new Error(`Не найден appimagetool: ${tool}`);
  run(tool, ["--appimage-extract-and-run", appDir, destination], {
    env: { ...process.env, ARCH: arch === "arm64" ? "aarch64" : "x86_64", APPIMAGE_EXTRACT_AND_RUN: "1" },
  });
  await chmod(destination, 0o755);
  await rm(appDir, { recursive: true, force: true });
}

await rm(artifacts, { recursive: true, force: true });
await mkdir(artifacts, { recursive: true });
process.env.READLY_NO_LEGACY = process.env.READLY_NO_LEGACY || "1";
const packed = await pack({ root, platform, arch, includeLegacy: false });
const prefix = `Readly-${version}-${platform}-${arch}`;

if (platform === "linux") {
  const tarName = `${prefix}.tar.gz`;
  run("tar", ["-czf", path.join(artifacts, tarName), "-C", path.dirname(packed), path.basename(packed)]);
  await writeDeb(packed, path.join(artifacts, `readly_${debianVersion(version)}_${debianArch(arch)}.deb`));
  await writeAppImage(packed, path.join(artifacts, `${prefix}.AppImage`));
} else if (platform === "win32") {
  const zipName = `${prefix}.zip`;
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Compress-Archive -Path '${packed.replaceAll("'", "''")}\\*' -DestinationPath '${path.join(artifacts, zipName).replaceAll("'", "''")}' -Force`]);
} else if (platform === "darwin") {
  const app = path.join(packed, "Readly.app");
  const zipName = `${prefix}.zip`;
  run("ditto", ["-c", "-k", "--keepParent", app, path.join(artifacts, zipName)]);
  run("hdiutil", ["create", "-volname", "Readly", "-srcfolder", app, "-ov", "-format", "UDZO", path.join(artifacts, `${prefix}.dmg`)]);
} else {
  throw new Error(`Релизная упаковка не поддерживает платформу ${platform}.`);
}

console.log(`Артефакты релиза: ${artifacts}`);
