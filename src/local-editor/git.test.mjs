import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGit } from "./git.mjs";
import { handleGitRequest } from "./request.mjs";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "editor-git-"));
  const remote = path.join(dir, "remote.git");
  const repo = path.join(dir, "repo");
  sh(dir, "init", "--quiet", "--bare", "-b", "main", remote);
  sh(dir, "init", "--quiet", "-b", "main", repo);
  sh(repo, "config", "user.name", "Test");
  sh(repo, "config", "user.email", "test@example.com");
  sh(repo, "config", "commit.gpgsign", "false");
  await mkdir(path.join(repo, "src/content/blog/ko"), { recursive: true });
  await writeFile(path.join(repo, "src/content/blog/ko/old.mdx"), "old\n");
  await writeFile(path.join(repo, "src/content/blog/ko/gone.mdx"), "gone\n");
  await writeFile(path.join(repo, "code.ts"), "1\n");
  sh(repo, "add", ".");
  sh(repo, "commit", "--quiet", "-m", "init");
  sh(repo, "remote", "add", "origin", remote);
  sh(repo, "push", "--quiet", "-u", "origin", "main");
  return { dir, remote, repo };
}

test("publish commits only post changes (add, edit, delete) and pushes", async () => {
  const { dir, remote, repo } = await setup();
  try {
    const git = createGit(repo);
    assert.deepEqual((await git.status()).changes, []);
    await assert.rejects(git.publish("empty"), { status: 409 });

    await writeFile(path.join(repo, "src/content/blog/ko/new.mdx"), "new\n");
    await writeFile(path.join(repo, "src/content/blog/ko/old.mdx"), "edited\n");
    await unlink(path.join(repo, "src/content/blog/ko/gone.mdx"));
    // 글과 무관한 변경(미리 staged 된 것 포함)은 커밋에 섞이면 안 됩니다.
    await writeFile(path.join(repo, "code.ts"), "2\n");
    sh(repo, "add", "code.ts");

    const before = await git.status();
    assert.equal(before.branch, "main");
    assert.equal(before.ahead, 0);
    assert.deepEqual(
      before.changes.map((c) => `${c.kind} ${c.path}`).sort(),
      [
        "added src/content/blog/ko/new.mdx",
        "deleted src/content/blog/ko/gone.mdx",
        "modified src/content/blog/ko/old.mdx",
      ],
    );

    await assert.rejects(git.publish("  "), { status: 400 });
    const result = await git.publish("post: 글 3개 업데이트");
    assert.equal(result.pushed, true);
    assert.equal(result.ahead, 0);
    assert.deepEqual(result.changes, []);
    assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "post: 글 3개 업데이트");
    assert.deepEqual(
      sh(remote, "show", "--name-status", "--format=", "main").split("\n").sort(),
      ["A\tsrc/content/blog/ko/new.mdx", "D\tsrc/content/blog/ko/gone.mdx", "M\tsrc/content/blog/ko/old.mdx"],
    );
    // 코드 변경은 staged 상태 그대로 남아 있습니다.
    assert.equal(sh(repo, "diff", "--cached", "--name-only"), "code.ts");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejected push keeps the commit and push-only retries it", async () => {
  const { dir, remote, repo } = await setup();
  try {
    // 다른 컴퓨터가 먼저 푸시한 상황
    const other = path.join(dir, "other");
    sh(dir, "clone", "--quiet", remote, other);
    sh(other, "-c", "user.name=O", "-c", "user.email=o@example.com", "commit", "--quiet", "--allow-empty", "-m", "elsewhere");
    sh(other, "push", "--quiet");

    const git = createGit(repo);
    await writeFile(path.join(repo, "src/content/blog/ko/new.mdx"), "new\n");
    const result = await git.publish("post: new");
    assert.equal(result.pushed, false);
    assert.match(result.pushError, /거절/);
    assert.equal(result.ahead, 1);
    assert.equal(sh(repo, "log", "-1", "--format=%s"), "post: new");

    sh(repo, "pull", "--quiet", "--rebase");
    const pushed = await git.push();
    assert.equal(pushed.ahead, 0);
    assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "post: new");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("git API is local-only and validates actions", async () => {
  const url = "http://localhost:4321/gabrielyoon7/__local-editor/git/";
  const calls = [];
  const fake = {
    status: async () => ({ branch: "main", changes: [], ahead: 0 }),
    publish: async (message) => (calls.push(message), { pushed: true }),
    push: async () => ({ ahead: 0 }),
  };
  const post = (body, headers = {}, address = "127.0.0.1") =>
    handleGitRequest(
      new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
      address,
      fake,
    );
  assert.equal((await handleGitRequest(new Request(url), "127.0.0.1", fake)).status, 200);
  assert.equal((await post({ action: "publish", message: "m" })).status, 200);
  assert.deepEqual(calls, ["m"]);
  assert.equal((await post({ action: "nope" })).status, 400);
  assert.equal((await post({ action: "push" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post({ action: "push" }, {}, "10.0.0.2")).status, 403);
  assert.equal((await handleGitRequest(new Request(url, { method: "DELETE" }), "127.0.0.1", fake)).status, 405);
});
