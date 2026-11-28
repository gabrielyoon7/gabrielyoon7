import { execFile } from "node:child_process";
import { EditorError } from "./store.mjs";

/** 편집기가 커밋할 수 있는 경로. 이 밖의 변경(코드 등)은 건드리지 않습니다. */
export const CONTENT_PATHS = ["src/content/blog", "src/assets/blog", "public/images"];

function run(cwd, args, { timeout = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout,
        maxBuffer: 10_000_000,
        // 비밀번호·passphrase 입력을 기다리며 멈추지 않도록 합니다.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stderr = String(stderr || error.message).trim();
          error.timedOut = error.killed;
          reject(error);
        } else resolve(String(stdout));
      },
    );
  });
}

const kindOf = (xy) =>
  xy === "??" || xy.includes("A") ? "added" : xy.includes("D") ? "deleted" : "modified";

/** 푸시 실패를 사람이 읽을 수 있는 문장으로 바꿉니다. */
function pushError(error) {
  const text = error.stderr || "";
  if (error.timedOut)
    return "푸시가 시간 안에 끝나지 않았습니다. SSH 키(ssh-agent)나 네트워크를 확인하세요.";
  if (/non-fast-forward|fetch first|rejected/i.test(text))
    return "원격에 이 컴퓨터에 없는 커밋이 있어 푸시가 거절되었습니다. 터미널에서 원격 상태를 확인한 뒤 다시 시도하세요. (pnpm clear로 기록이 바뀐 경우 docs/README.md의 동기화 절차 참고)";
  if (/permission denied|authentication|could not read|publickey/i.test(text))
    return "GitHub 인증에 실패했습니다. 터미널에서 git push가 되는지 확인하세요.";
  return `푸시에 실패했습니다: ${text.split("\n").slice(-3).join(" ")}`;
}

/**
 * 글 관련 변경을 모아 한 번에 커밋하고 푸시합니다.
 * exclusive는 글 저장과 같은 큐에서 실행해 저장 도중 커밋되지 않게 합니다.
 */
export function createGit(root, { exclusive = (work) => work(), remote = "origin" } = {}) {
  const git = (args, options) => run(root, args, options);

  async function branch() {
    try {
      return (await git(["symbolic-ref", "--short", "-q", "HEAD"])).trim();
    } catch {
      throw new EditorError(409, "브랜치에 있지 않습니다(detached HEAD). 터미널에서 브랜치를 확인하세요.");
    }
  }
  async function changes() {
    const out = await git([
      "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...CONTENT_PATHS,
    ]);
    return out
      .split("\0")
      .filter(Boolean)
      .map((entry) => ({ path: entry.slice(3), kind: kindOf(entry.slice(0, 2)) }));
  }
  /** 원격보다 앞선 커밋 수. 추적 브랜치가 없으면 null. */
  async function ahead() {
    try {
      return Number((await git(["rev-list", "--count", "@{upstream}..HEAD"])).trim());
    } catch {
      return null;
    }
  }
  async function status() {
    const [name, files, count] = [await branch(), await changes(), await ahead()];
    return { branch: name, changes: files, ahead: count };
  }
  async function push() {
    const name = await branch();
    try {
      await git(["push", remote, `HEAD:refs/heads/${name}`], { timeout: 90_000 });
      // 추적 브랜치 정보를 최신으로 유지해 ahead 계산이 맞게 합니다.
      await git(["fetch", "--quiet", remote, name]).catch(() => {});
    } catch (error) {
      throw new EditorError(502, pushError(error));
    }
  }
  return {
    status: () => exclusive(status),
    push: () =>
      exclusive(async () => {
        await push();
        return status();
      }),
    publish: (message) =>
      exclusive(async () => {
        if (typeof message !== "string" || !message.trim() || message.length > 2000)
          throw new EditorError(400, "커밋 메시지를 입력하세요.");
        await branch();
        const files = (await changes()).map((change) => change.path);
        if (!files.length) throw new EditorError(409, "커밋할 글 변경사항이 없습니다.");
        // 다른 곳에 미리 staged 해 둔 변경은 섞지 않고, 글 파일만 커밋합니다.
        await git(["add", "-A", "--", ...files]);
        try {
          await git(["commit", "--quiet", "-m", message.trim(), "--only", "--", ...files]);
        } catch (error) {
          throw new EditorError(500, `커밋에 실패했습니다: ${error.stderr.split("\n").slice(-2).join(" ")}`);
        }
        const commit = (await git(["rev-parse", "--short", "HEAD"])).trim();
        try {
          await push();
          return { commit, pushed: true, ...(await status()) };
        } catch (error) {
          // 커밋은 남아 있으므로 화면에서 '푸시만 다시 시도'할 수 있습니다.
          return { commit, pushed: false, pushError: error.message, ...(await status()) };
        }
      }),
  };
}
