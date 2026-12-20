import { execFile } from "node:child_process";
import {
  appendFile,
  cp,
  mkdtemp,
  mkdir,
  readFile,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import {
  BUNDLE_PATHS,
  CLAUDE_PROJECT_LOCK_PATH,
  CLAUDE_PROJECT_MANIFEST_PATH,
  CLAUDE_PROJECT_PREFIX,
  CLAUDE_PROJECT_REPOSITORY,
  GENERATED_SKILLS_MANIFEST_PATH,
  MAX_CONTENT_ARCHIVE_ENTRIES,
  assertNoForbiddenText,
  inspectSourceBundle,
  isAllowedBundlePath,
  isSafeClaudeProjectSourcePath,
  isSafeRelativePath,
} from "../../scripts/lib/plugin-bundle.mjs";
import {
  assertSnapshotContainsOnly,
  isIncludedClaudeProjectSourcePath,
  readSourceFile,
} from "../../scripts/sync-claude-project.mjs";
import {
  releaseFilenames,
  sha256File,
  verifyReleaseArtifacts,
} from "../../scripts/lib/release-contract.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const resourcesRoot = path.join(
  repositoryRoot,
  "installer/src-tauri/resources",
);
const tauriCli = path.join(
  repositoryRoot,
  "installer/node_modules/@tauri-apps/cli/tauri.js",
);
const releaseVersion = JSON.parse(
  await readFile(path.join(repositoryRoot, "installer/package.json"), "utf8"),
).version;
const embeddedPluginVersion = JSON.parse(
  await readFile(
    path.join(repositoryRoot, "plugins/lidfly/.codex-plugin/plugin.json"),
    "utf8",
  ),
).version;
const mismatchedVersion = "9.9.9";

async function fakeReleaseDirectory() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "lidfly-release-test-"),
  );
  await cp(
    path.join(resourcesRoot, "plugin-bundle"),
    path.join(directory, "plugin-bundle"),
    {
      recursive: true,
    },
  );
  await cp(
    path.join(resourcesRoot, "plugin-bundle-files.json"),
    path.join(directory, "plugin-bundle-files.json"),
  );
  for (const filename of releaseFilenames(releaseVersion)) {
    await writeFile(path.join(directory, filename), `test ${filename}`);
  }
  return directory;
}

async function signingEvidence(directory) {
  const names = releaseFilenames(releaseVersion);
  const hashes = new Map(
    await Promise.all(
      names.map(async (filename) => [
        filename,
        await sha256File(path.join(directory, filename)),
      ]),
    ),
  );
  return {
    schema_version: 1,
    release_version: releaseVersion,
    apple: {
      developer_id: true,
      hardened_runtime: true,
      notarized: true,
      stapled: true,
      gatekeeper_accepted: true,
      team_id: "HV66937AWS",
      signing_identity_sha1: "a".repeat(40),
      architectures: ["x86_64", "arm64"],
      dmg_sha256: hashes.get(names[0]),
      updater_sha256: hashes.get(names[1]),
    },
    windows: {
      authenticode_status: "NotSigned",
      release_policy: "tauri_updater_signature_only",
      architecture: "x86_64",
      installer_sha256: hashes.get(names[3]),
      updater_signature_verified: true,
    },
  };
}

describe("plugin bundle contract", () => {
  it("uses the exact stable allowlist and produces a deterministic digest", async () => {
    const first = await inspectSourceBundle(repositoryRoot);
    const second = await inspectSourceBundle(repositoryRoot);
    expect(first.metadata.files.map((file) => file.path)).toEqual(BUNDLE_PATHS);
    expect(first.metadata.plugin_bundle_sha256).toBe(
      second.metadata.plugin_bundle_sha256,
    );
    expect(first.metadata.files).toEqual(second.metadata.files);
    expect(BUNDLE_PATHS).toContain(GENERATED_SKILLS_MANIFEST_PATH);
    const generatedSkills = JSON.parse(
      await readFile(
        path.join(repositoryRoot, GENERATED_SKILLS_MANIFEST_PATH),
        "utf8",
      ),
    );
    expect(
      BUNDLE_PATHS.filter(
        (relativePath) =>
          relativePath.startsWith("plugins/lidfly/skills/") &&
          relativePath.endsWith("/SKILL.md"),
      ),
    ).toHaveLength(Object.keys(generatedSkills.skills).length);
    expect([...BUNDLE_PATHS].sort()).toEqual([...BUNDLE_PATHS]);
  });

  it("embeds the claude-project snapshot with provenance", async () => {
    expect(BUNDLE_PATHS).toContain(CLAUDE_PROJECT_MANIFEST_PATH);
    expect(BUNDLE_PATHS).toContain(CLAUDE_PROJECT_LOCK_PATH);
    const projectFiles = BUNDLE_PATHS.filter(
      (relativePath) =>
        relativePath.startsWith(CLAUDE_PROJECT_PREFIX) &&
        relativePath !== CLAUDE_PROJECT_MANIFEST_PATH,
    );
    expect(projectFiles.length).toBeGreaterThan(0);
    expect(projectFiles).toContain("claude-project/CLAUDE.md");

    const inspected = await inspectSourceBundle(repositoryRoot);
    expect(inspected.metadata.schema_version).toBe(3);
    expect(inspected.metadata.claude_project.repository).toBe(
      CLAUDE_PROJECT_REPOSITORY,
    );
    expect(inspected.metadata.claude_project.file_count).toBe(
      projectFiles.length,
    );
    const lock = JSON.parse(
      await readFile(
        path.join(repositoryRoot, CLAUDE_PROJECT_LOCK_PATH),
        "utf8",
      ),
    );
    expect(inspected.metadata.claude_project.commit).toBe(lock.source.commit);
    expect(inspected.metadata.claude_project.project_tree_sha256).toBe(
      lock.project_tree_sha256,
    );
    for (const excludedPath of [
      "claude-project/.claude/notify.mp3",
      "claude-project/.claude/settings.json",
      "claude-project/.codex/hooks.json",
      "claude-project/.codex/notify.mp3",
      "claude-project/.codex/notify_project.py",
      "claude-project/.mcp.json",
    ]) {
      expect(projectFiles).not.toContain(excludedPath);
    }
    expect(
      projectFiles.some((relativePath) =>
        relativePath.startsWith("claude-project/.github/"),
      ),
    ).toBe(false);
  });

  it("keeps installer control paths out of the claude-project allowlist", () => {
    expect(isAllowedBundlePath("claude-project/CLAUDE.md")).toBe(true);
    expect(
      isAllowedBundlePath("claude-project/.claude/skills/x/SKILL.md"),
    ).toBe(true);
    expect(isAllowedBundlePath("claude-project/.git/config")).toBe(false);
    expect(
      isAllowedBundlePath("claude-project/.lidfly-installer/state.json"),
    ).toBe(false);
    expect(isAllowedBundlePath("claude-project/../escape.md")).toBe(false);
    expect(isSafeClaudeProjectSourcePath("a/\u0001b.md")).toBe(false);
    expect(isSafeClaudeProjectSourcePath("a/\u007fb.md")).toBe(false);
  });

  it("filters executable project hooks and repository-only workflows", () => {
    expect(isIncludedClaudeProjectSourcePath("CLAUDE.md")).toBe(true);
    expect(isIncludedClaudeProjectSourcePath(".claude/settings.json")).toBe(
      false,
    );
    expect(isIncludedClaudeProjectSourcePath(".codex/hooks.json")).toBe(false);
    expect(
      isIncludedClaudeProjectSourcePath(
        ".github/workflows/release-on-push.yml",
      ),
    ).toBe(false);
    expect(isIncludedClaudeProjectSourcePath(".mcp.json")).toBe(false);
    expect(
      isIncludedClaudeProjectSourcePath(".codex/skills/demo/SKILL.md"),
    ).toBe(false);
    expect(
      isIncludedClaudeProjectSourcePath(".openclaw/skills/demo/SKILL.md"),
    ).toBe(false);
    expect(
      isIncludedClaudeProjectSourcePath("skills-source/demo/SKILL.md"),
    ).toBe(false);
    expect(
      isIncludedClaudeProjectSourcePath(".claude/skills/demo/SKILL.md"),
    ).toBe(true);
    expect(
      isIncludedClaudeProjectSourcePath(".agents/skills/demo/SKILL.md"),
    ).toBe(true);
  });

  it("keeps the bundle within the published installer archive limit", async () => {
    const rust = await readFile(
      new URL("../src-tauri/src/content_update.rs", import.meta.url),
      "utf8",
    );
    const limit = Number(
      rust.match(/const MAX_ARCHIVE_ENTRIES: usize = (\d+);/u)?.[1],
    );
    expect(limit).toBe(MAX_CONTENT_ARCHIVE_ENTRIES);
    expect(BUNDLE_PATHS.length + 1).toBeLessThanOrEqual(limit);
  });

  it("detects unknown snapshot files before managed files are removed", async () => {
    const snapshot = await mkdtemp(
      path.join(os.tmpdir(), "lidfly-snapshot-preflight-test-"),
    );
    await writeFile(path.join(snapshot, "CLAUDE.md"), "managed");
    await writeFile(path.join(snapshot, "user-notes.md"), "preserve");
    await expect(
      assertSnapshotContainsOnly(snapshot, ["CLAUDE.md"]),
    ).rejects.toThrow(/user-notes\.md/u);
    expect(await readFile(path.join(snapshot, "CLAUDE.md"), "utf8")).toBe(
      "managed",
    );
    expect(await readFile(path.join(snapshot, "user-notes.md"), "utf8")).toBe(
      "preserve",
    );
  });

  it("materializes in-repository file symlinks and rejects escaping links", async () => {
    const parent = await mkdtemp(
      path.join(os.tmpdir(), "lidfly-snapshot-symlink-test-"),
    );
    const source = path.join(parent, "source");
    await mkdir(path.join(source, "docs"), { recursive: true });
    await writeFile(path.join(source, "AGENTS.md"), "shared instructions");
    await writeFile(path.join(parent, "outside.md"), "outside");
    await symlink("AGENTS.md", path.join(source, "CLAUDE.md"));
    await symlink("../outside.md", path.join(source, "escape.md"));
    await symlink("docs", path.join(source, "docs-link"));

    const file = await readSourceFile(source, "CLAUDE.md");
    expect(file.bytes.toString("utf8")).toBe("shared instructions");
    await expect(readSourceFile(source, "escape.md")).rejects.toThrow(
      /outside the source repository/u,
    );
    await expect(readSourceFile(source, "docs-link")).rejects.toThrow(
      /regular file/u,
    );
  });

  it("allows documented secret placeholders but rejects real credentials", () => {
    expect(() =>
      assertNoForbiddenText(
        "docs/setup-codex.md",
        Buffer.from('headers = { Authorization = "Bearer YOUR_API_KEY" }'),
      ),
    ).not.toThrow();
    expect(() =>
      assertNoForbiddenText(
        "config.json",
        Buffer.from('authorization = "Bearer sk-live-secret-value"'),
      ),
    ).toThrow(/секрет или токен/u);
  });

  it("rejects traversal, absolute paths and Windows separators", () => {
    expect(isSafeRelativePath("plugins/lidfly/.mcp.json")).toBe(true);
    expect(isSafeRelativePath("../secret")).toBe(false);
    expect(isSafeRelativePath("/tmp/secret")).toBe(false);
    expect(isSafeRelativePath("plugins\\lidfly\\.mcp.json")).toBe(false);
    expect(
      isAllowedBundlePath(
        "plugins/lidfly/skills/semantic-core/references/output-format.md",
      ),
    ).toBe(true);
    expect(
      isAllowedBundlePath("plugins/lidfly/skills/semantic-core/README.md"),
    ).toBe(false);
    expect(isAllowedBundlePath("plugins/lidfly/README.md")).toBe(false);
  });

  it("rejects unknown files in a built bundle", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "lidfly-bundle-test-"),
    );
    const bundleRoot = path.join(directory, "plugin-bundle");
    await cp(path.join(resourcesRoot, "plugin-bundle"), bundleRoot, {
      recursive: true,
    });
    await mkdir(path.join(bundleRoot, "unknown"));
    await writeFile(path.join(bundleRoot, "unknown/file.txt"), "not allowed");
    await expect(
      execFileAsync(
        process.execPath,
        [
          path.join(repositoryRoot, "scripts/verify-plugin-bundle.mjs"),
          bundleRoot,
          path.join(resourcesRoot, "plugin-bundle-files.json"),
        ],
        { cwd: repositoryRoot },
      ),
    ).rejects.toThrow();
  });
});

describe("release artifact contract", () => {
  it("requires exactly the five versioned filenames", () => {
    expect(releaseFilenames("1.2.3")).toEqual([
      "LidFly Plugin Lapki_1.2.3_universal.dmg",
      "LidFly Plugin Lapki_1.2.3_universal.app.tar.gz",
      "LidFly Plugin Lapki_1.2.3_universal.app.tar.gz.sig",
      "LidFly Plugin Lapki_1.2.3_x64-setup.exe",
      "LidFly Plugin Lapki_1.2.3_x64-setup.exe.sig",
    ]);
  });

  it("writes updater config without Windows certificate credentials", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "lidfly-release-config-test-"),
    );
    const output = path.join(directory, "tauri-release.json");
    const environment = {
      ...process.env,
      LIDFLY_RELEASE_PLATFORM: "windows",
      TAURI_UPDATER_PUBLIC_KEY: Buffer.from(
        "untrusted comment: test public key\nRWQtest-public-key",
      ).toString("base64"),
    };
    await execFileAsync(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts/write-release-tauri-config.mjs"),
        output,
      ],
      { cwd: repositoryRoot, env: environment },
    );
    const config = JSON.parse(await readFile(output, "utf8"));
    expect(config.plugins.updater.pubkey).toBe(
      environment.TAURI_UPDATER_PUBLIC_KEY,
    );
    expect(config).not.toHaveProperty("bundle.windows.certificateThumbprint");
    expect(config).not.toHaveProperty("bundle.windows.timestampUrl");
  });

  it("accepts a complete local fixture when platform/signature checks are explicitly skipped", async () => {
    const directory = await fakeReleaseDirectory();
    const result = await verifyReleaseArtifacts({
      version: releaseVersion,
      artifactsDir: directory,
      pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
      repositoryRoot,
      skipPlatformSignatures: true,
      skipUpdaterSignatures: true,
    });
    expect(result.artifacts).toHaveLength(5);
  });

  it("fails closed when an artifact is missing or an unexpected alias exists", async () => {
    const missingDirectory = await fakeReleaseDirectory();
    const required = releaseFilenames(releaseVersion);
    await import("node:fs/promises").then(({ unlink }) =>
      unlink(path.join(missingDirectory, required[0])),
    );
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: missingDirectory,
        pluginMetadataPath: path.join(
          missingDirectory,
          "plugin-bundle-files.json",
        ),
        repositoryRoot,
        skipPlatformSignatures: true,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/Missing required release artifact/u);

    const aliasedDirectory = await fakeReleaseDirectory();
    await writeFile(
      path.join(
        aliasedDirectory,
        `LidFly Plugin Lapki_${releaseVersion}_universal (1).dmg`,
      ),
      "alias",
    );
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: aliasedDirectory,
        pluginMetadataPath: path.join(
          aliasedDirectory,
          "plugin-bundle-files.json",
        ),
        repositoryRoot,
        skipPlatformSignatures: true,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/Unexpected release artifact filenames/u);
  });

  it("fails closed when an updater signature file is empty", async () => {
    const directory = await fakeReleaseDirectory();
    await writeFile(
      path.join(directory, releaseFilenames(releaseVersion)[2]),
      "",
    );
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        skipPlatformSignatures: true,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/Release artifact is empty/u);
  });

  it("verifies real temporary updater signatures and rejects changed final bytes", async () => {
    const directory = await fakeReleaseDirectory();
    const keyDirectory = await mkdtemp(
      path.join(os.tmpdir(), "lidfly-updater-key-test-"),
    );
    const privateKey = path.join(keyDirectory, "test-updater.key");
    await execFileAsync(
      process.execPath,
      [
        tauriCli,
        "signer",
        "generate",
        "--write-keys",
        privateKey,
        "--password",
        "test-only-password",
        "--ci",
      ],
      { cwd: repositoryRoot },
    );
    const names = releaseFilenames(releaseVersion);
    for (const artifactIndex of [1, 3]) {
      const artifact = path.join(directory, names[artifactIndex]);
      await unlink(`${artifact}.sig`);
      await execFileAsync(
        process.execPath,
        [
          tauriCli,
          "signer",
          "sign",
          "--private-key-path",
          privateKey,
          "--password",
          "test-only-password",
          artifact,
        ],
        { cwd: repositoryRoot },
      );
    }
    const updaterPublicKey = (
      await readFile(`${privateKey}.pub`, "utf8")
    ).trim();
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        updaterPublicKey,
        skipPlatformSignatures: true,
      }),
    ).resolves.toMatchObject({ version: releaseVersion });

    await appendFile(path.join(directory, names[3]), "changed after signing");
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        updaterPublicKey,
        skipPlatformSignatures: true,
      }),
    ).rejects.toThrow(/signature verification failed/iu);
  }, 300_000);

  it("accepts complete platform evidence and rejects stale or failed signing checks", async () => {
    const directory = await fakeReleaseDirectory();
    const evidencePath = path.join(directory, "signing-evidence.json");
    const evidence = await signingEvidence(directory);
    await writeFile(evidencePath, JSON.stringify(evidence));
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        evidencePath,
        skipUpdaterSignatures: true,
      }),
    ).resolves.toMatchObject({ version: releaseVersion });

    evidence.windows.authenticode_status = "Valid";
    await writeFile(evidencePath, JSON.stringify(evidence));
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        evidencePath,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/updater-signature-only/iu);

    evidence.windows.authenticode_status = "NotSigned";
    evidence.windows.certificate_thumbprint = "b".repeat(40);
    await writeFile(evidencePath, JSON.stringify(evidence));
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        evidencePath,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/updater-signature-only/iu);

    delete evidence.windows.certificate_thumbprint;
    evidence.apple.stapled = false;
    await writeFile(evidencePath, JSON.stringify(evidence));
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        evidencePath,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/Apple signing/iu);

    evidence.apple.stapled = true;
    evidence.windows.architecture = "arm64";
    await writeFile(evidencePath, JSON.stringify(evidence));
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        evidencePath,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/updater-signature-only/iu);
  });

  it("rejects a built bundle whose bytes no longer match its metadata", async () => {
    const directory = await fakeReleaseDirectory();
    await appendFile(
      path.join(directory, "plugin-bundle/plugins/lidfly/.mcp.json"),
      "\n",
    );
    await expect(
      verifyReleaseArtifacts({
        version: releaseVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        skipPlatformSignatures: true,
        skipUpdaterSignatures: true,
      }),
    ).rejects.toThrow(/bundle SHA-256 mismatch|bundle file mismatch/iu);
  });

  it("allows installer artifacts and embedded plugin to use independent versions", async () => {
    const directory = await fakeReleaseDirectory();
    for (const [oldName, newName] of releaseFilenames(releaseVersion).map(
      (oldName, index) => [oldName, releaseFilenames(mismatchedVersion)[index]],
    )) {
      await cp(path.join(directory, oldName), path.join(directory, newName));
      await unlink(path.join(directory, oldName));
    }
    await expect(
      verifyReleaseArtifacts({
        version: mismatchedVersion,
        artifactsDir: directory,
        pluginMetadataPath: path.join(directory, "plugin-bundle-files.json"),
        repositoryRoot,
        skipPlatformSignatures: true,
        skipUpdaterSignatures: true,
      }),
    ).resolves.toMatchObject({
      version: mismatchedVersion,
      embeddedPluginVersion,
    });
  });
});
