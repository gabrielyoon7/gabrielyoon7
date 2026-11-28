import { useEffect, useRef, useState } from "react";
import {
  MDXEditor,
  headingsPlugin,
  listsPlugin,
  quotePlugin,
  thematicBreakPlugin,
  linkPlugin,
  linkDialogPlugin,
  imagePlugin,
  tablePlugin,
  codeBlockPlugin,
  codeMirrorPlugin,
  toolbarPlugin,
  UndoRedo,
  BoldItalicUnderlineToggles,
  BlockTypeSelect,
  ListsToggle,
  CreateLink,
  InsertImage,
  InsertTable,
  InsertCodeBlock,
  Separator,
} from "@mdxeditor/editor";
import "@mdxeditor/editor/style.css";
import "./writer.css";
import {
  LANGS,
  DEFAULT_LANG,
  CATEGORY_KEYS,
  CATEGORY_LABELS,
  DEFAULT_CATEGORY,
} from "../content/taxonomy.mjs";

type Lang = (typeof LANGS)[number];
type Category = (typeof CATEGORY_KEYS)[number];
const LANG_NAMES: Record<Lang, string> = { ko: "한국어", en: "English" };

type Metadata = {
  title: string;
  description: string;
  pubDate: string;
  category: Category;
  tags: string[];
  series?: string;
  seriesOrder?: number | null;
  pinned?: boolean;
  draft: boolean;
};
type Post = { id: string; metadata: Metadata; body: string; revision: string };
type Row = { id: string; lang: Lang; title: string; draft?: boolean; error?: boolean };
type Change = { path: string; kind: "added" | "modified" | "deleted" };
type GitStatus = { branch: string; changes: Change[]; ahead: number | null };
const KIND_LABELS: Record<Change["kind"], string> = { added: "추가", modified: "수정", deleted: "삭제" };
const POST_DIR = "src/content/blog/";
const langOf = (id: string) => id.split("/")[0] as Lang;
/** 미리보기 주소: 기본 언어는 /blog/, 그 외는 /<lang>/blog/ */
const previewPath = (id: string) => {
  const lang = langOf(id);
  const slug = id.slice(id.indexOf("/") + 1).replace(/\.mdx?$/, "");
  return `${lang === DEFAULT_LANG ? "" : `${lang}/`}blog/${encodeURIComponent(slug)}/`;
};
/** 예전 글에 없는 항목은 기본값으로 채워 폼에서 다룰 수 있게 합니다. */
const normalize = (post: Post): Post => ({
  ...post,
  metadata: {
    ...post.metadata,
    category: CATEGORY_KEYS.includes(post.metadata.category)
      ? post.metadata.category
      : DEFAULT_CATEGORY,
    series: post.metadata.series ?? "",
    seriesOrder: post.metadata.seriesOrder ?? null,
    pinned: post.metadata.pinned === true,
  },
});
const specialMDX = (body: string) =>
  /^(import|export)\s/m.test(body) ||
  /<[A-Za-z]|\{/.test(body.replace(/```[\s\S]*?```/g, ""));
const snapshot = (post: Post) => JSON.stringify([post.metadata, post.body]);
/** 블로그와 같은 규칙: data-theme가 있으면 그 값, 없으면 시스템 설정 */
const isDark = () => {
  const theme = document.documentElement.dataset.theme;
  return theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
};

export default function Writer({ base }: { base: string }) {
  const api = `${base.replace(/\/$/, "")}/__local-editor/posts/`;
  const gitApi = `${base.replace(/\/$/, "")}/__local-editor/git/`;
  const [rows, setRows] = useState<Row[]>([]);
  const [post, setPost] = useState<Post | null>(null);
  const current = useRef<Post | null>(null);
  const saved = useRef("");
  const saving = useRef<Promise<boolean> | null>(null);
  const deleting = useRef(false);
  const [status, setStatus] = useState("글을 선택하거나 새 글을 만드세요.");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [newLang, setNewLang] = useState<Lang>(DEFAULT_LANG);
  const [source, setSource] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [autoSave, setAutoSave] = useState(true);
  const [git, setGit] = useState<GitStatus | null>(null);
  const [gitError, setGitError] = useState("");
  const [gitNotice, setGitNotice] = useState("");
  const [message, setMessage] = useState("");
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setDark(isDark());
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  function toggleTheme() {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // 저장소가 막혀 있어도 이번 화면에서는 적용됩니다.
    }
    setDark(!dark);
  }
  async function request(path = "", method = "GET", data?: unknown, endpoint = api) {
    const response = await fetch(`${endpoint}${path}`, {
      method,
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error("글 저장 API에 연결하지 못했습니다. 개발 서버를 재시작한 뒤 이 페이지를 새로고침해 주세요.");
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "요청에 실패했습니다.");
    return result;
  }
  async function refreshGit() {
    try {
      setGit(await request("", "GET", undefined, gitApi));
    } catch (e) {
      setGitError((e as Error).message);
    }
  }
  async function refresh() {
    void refreshGit();
    setRows(await request());
  }
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, []);
  function change(next: Post) {
    if (deleting.current) return;
    current.current = next;
    setPost(next);
    setStatus("저장되지 않은 변경사항");
  }
  function metadata(key: keyof Metadata, value: unknown) {
    if (current.current)
      change({
        ...current.current,
        metadata: { ...current.current.metadata, [key]: value },
      });
  }
  async function save(): Promise<boolean> {
    if (deleting.current) return false;
    if (saving.current) return saving.current;
    const work = (async () => {
      try {
        while (!deleting.current && current.current && snapshot(current.current) !== saved.current) {
          const sent = current.current;
          const sentSnapshot = snapshot(sent);
          setStatus("저장 중…");
          setError("");
          const result = await request("", "PUT", sent);
          saved.current = sentSnapshot;
          if (current.current?.id === sent.id) {
            current.current = { ...current.current, revision: result.revision };
            setPost(current.current);
          }
        }
        setStatus(`저장됨 · ${new Date().toLocaleTimeString("ko-KR")}`);
        void refresh().catch(() => {});
        return true;
      } catch (e) {
        setError((e as Error).message);
        setStatus("저장 실패 · 변경사항이 브라우저에 남아 있습니다.");
        return false;
      }
    })();
    saving.current = work;
    try {
      return await work;
    } finally {
      saving.current = null;
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!autoSave || !post || snapshot(post) === saved.current) return;
    const timer = setTimeout(() => {
      void saveRef.current();
    }, 1200);
    return () => clearTimeout(timer);
  }, [post, autoSave]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (current.current && snapshot(current.current) !== saved.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("keydown", key);
    };
  }, []);
  async function open(id?: string, translateTo?: Lang) {
    setBusy(true);
    try {
      if (current.current && !(await save())) return;
      const next: Post = normalize(
        id && !translateTo
          ? await request(`?id=${encodeURIComponent(id)}`)
          : translateTo
            ? await request("", "POST", { lang: translateTo, translationOf: id })
            : await request("", "POST", { title, lang: newLang }),
      );
      current.current = next;
      saved.current = snapshot(next);
      setPost(next);
      setSource(specialMDX(next.body));
      setEditorKey((k) => k + 1);
      setError("");
      setStatus("저장됨");
      setTitle("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (busy || deleting.current || !current.current) return;
    if (!window.confirm(`“${current.current.metadata.title}” 글을 삭제할까요?\n게시글 파일과 저장하지 않은 변경사항이 삭제됩니다. 이 작업은 되돌릴 수 없습니다.`)) return;
    deleting.current = true;
    setBusy(true);
    setError("");
    try {
      if (saving.current) await saving.current;
      const selected = current.current!;
      setStatus("삭제 중…");
      await request("", "DELETE", { id: selected.id, revision: selected.revision });
      current.current = null;
      saved.current = "";
      setPost(null);
      setRows((items) => items.filter((row) => row.id !== selected.id));
      void refreshGit();
      setError("");
      setStatus("글을 삭제했습니다.");
    } catch (e) {
      setError((e as Error).message);
      setStatus("삭제 실패 · 글이 유지됩니다.");
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  }
  /** 지금까지의 글 추가·수정·삭제를 커밋 하나로 묶어 푸시합니다. */
  async function publish(pushOnly = false) {
    if (busy) return;
    setBusy(true);
    setGitError("");
    setGitNotice("");
    try {
      if (current.current && !(await save())) return;
      const latest: GitStatus = await request("", "GET", undefined, gitApi);
      setGit(latest);
      if (pushOnly) {
        if (!window.confirm(`아직 푸시하지 않은 커밋 ${latest.ahead ?? ""}개를 origin/${latest.branch}에 푸시할까요?`)) return;
        setGitNotice("푸시 중…");
        setGit(await request("", "POST", { action: "push" }, gitApi));
        setGitNotice("푸시 완료 · GitHub Actions가 배포를 시작합니다.");
        return;
      }
      if (!latest.changes.length) {
        setGitNotice("커밋할 글 변경사항이 없습니다.");
        return;
      }
      const list = latest.changes
        .slice(0, 15)
        .map((c) => `· ${KIND_LABELS[c.kind]} ${c.path}`)
        .join("\n");
      const more = latest.changes.length > 15 ? `\n… 외 ${latest.changes.length - 15}개` : "";
      if (!window.confirm(`파일 ${latest.changes.length}개를 커밋하고 origin/${latest.branch}에 푸시할까요?\n푸시하면 바로 배포됩니다.\n\n${list}${more}`)) return;
      setGitNotice("커밋·푸시 중…");
      const result = await request("", "POST", { action: "publish", message: message.trim() || defaultMessage(latest) }, gitApi);
      setGit(result);
      setMessage("");
      if (result.pushed) setGitNotice(`커밋 ${result.commit} · 푸시 완료. GitHub Actions가 배포를 시작합니다.`);
      else {
        setGitNotice(`커밋 ${result.commit}은 만들었지만 푸시하지 못했습니다.`);
        setGitError(result.pushError);
      }
    } catch (e) {
      setGitNotice("");
      setGitError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function defaultMessage(status: GitStatus | null = git) {
    const posts = (status?.changes ?? []).filter((c) => c.path.startsWith(POST_DIR));
    if (posts.length === 1) {
      const id = posts[0].path.slice(POST_DIR.length);
      const title = rows.find((row) => row.id === id)?.title ?? id;
      return `post: ${KIND_LABELS[posts[0].kind]} ${title}`;
    }
    return `post: 글 ${posts.length || status?.changes.length || 0}개 업데이트`;
  }
  const draftOf = (path: string) =>
    path.startsWith(POST_DIR) && rows.find((row) => row.id === path.slice(POST_DIR.length))?.draft;
  return (
    <div className="writer">
      <header className="writer-header">
        <a className="writer-back" href={base}>
          ← 블로그
        </a>
        <strong>글 작성</strong>
        <span className="local-badge">LOCAL ONLY</span>
        <button
          className="theme-toggle"
          type="button"
          aria-label={dark ? "라이트 모드로 전환" : "다크 모드로 전환"}
          title={dark ? "라이트 모드" : "다크 모드"}
          onClick={toggleTheme}
        >
          {dark ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4.25" />
              <path d="M12 2.75v2M12 19.25v2M2.75 12h2M19.25 12h2M5.46 5.46l1.41 1.41M17.13 17.13l1.41 1.41M5.46 18.54l1.41-1.41M17.13 6.87l1.41-1.41" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <path d="M20.25 14.6A8.25 8.25 0 0 1 9.4 3.75a8.25 8.25 0 1 0 10.85 10.85Z" />
            </svg>
          )}
        </button>
      </header>
      <div className="writer-grid">
        <aside>
          <section className="publish" aria-label="커밋과 푸시">
            <h2>
              배포 대기
              {git && <small>{git.branch}</small>}
            </h2>
            {git && git.changes.length > 0 ? (
              <ul>
                {git.changes.map((c) => (
                  <li key={c.path} className={`change-${c.kind}`}>
                    <b>{KIND_LABELS[c.kind]}</b>
                    <span title={c.path}>{c.path.replace(POST_DIR, "")}</span>
                    {draftOf(c.path) && <em>초안</em>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">{git ? "커밋할 글 변경사항이 없습니다." : "Git 상태를 확인하는 중…"}</p>
            )}
            {git && git.changes.length > 0 && (
              <>
                <input
                  aria-label="커밋 메시지"
                  placeholder={defaultMessage()}
                  value={message}
                  maxLength={2000}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <button className="btn" disabled={busy} onClick={() => void publish()}>
                  커밋 & 푸시
                </button>
              </>
            )}
            {git && !git.changes.length && !!git.ahead && (
              <button disabled={busy} onClick={() => void publish(true)}>
                푸시 안 된 커밋 {git.ahead}개 푸시
              </button>
            )}
            {gitNotice && <p className="hint" role="status">{gitNotice}</p>}
            {gitError && <p className="error" role="alert">{gitError}</p>}
          </section>
          <h2>내 글</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void open();
            }}
          >
            <select
              aria-label="새 글 언어"
              value={newLang}
              onChange={(e) => setNewLang(e.target.value as Lang)}
            >
              {LANGS.map((lang) => (
                <option key={lang} value={lang}>
                  {LANG_NAMES[lang]}
                </option>
              ))}
            </select>
            <input
              aria-label="새 글 제목"
              placeholder="새 글 제목"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              maxLength={200}
            />
            <button disabled={busy || !title.trim()} type="submit">
              ＋ 새 글 만들기
            </button>
          </form>
          <nav aria-label="로컬 글 목록">
            {rows.map((row) => (
              <button
                key={row.id}
                disabled={busy}
                aria-current={post?.id === row.id ? "page" : undefined}
                onClick={() => void open(row.id)}
              >
                <span>
                  {row.title}
                  {row.draft && !row.error && <em className="draft-badge">초안</em>}
                </span>
                <small>
                  {LANG_NAMES[row.lang] ?? row.lang} ·{" "}
                  {row.error ? "파일 확인 필요 · " : ""}
                  {row.id.slice(row.id.indexOf("/") + 1)}
                </small>
              </button>
            ))}
          </nav>
          <p className="hint">
            파일은 src/content/blog/&lt;언어&gt;/에 저장됩니다. 언어 폴더에 같은
            파일명이 있으면 번역본으로 연결됩니다. 작업을 마치면 위의 커밋 &amp;
            푸시로 한 번에 배포합니다.
          </p>
        </aside>
        <main>
          <div role="status" className="save-status">
            {status}
          </div>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          {!post ? (
            <div className="empty">
              <h1>브라우저에서 바로 쓰세요.</h1>
              <p>왼쪽에서 새 글을 만들거나 작성 중인 글을 여세요.</p>
            </div>
          ) : (
            <>
              <div className="document-actions">
                <code>{post.id}</code>
                <label>
                  <input
                    type="checkbox"
                    checked={autoSave}
                    onChange={(e) => setAutoSave(e.target.checked)}
                  />{" "}
                  자동 저장
                </label>
                <button className="btn" disabled={busy} onClick={() => void save()}>
                  저장 ⌘/Ctrl S
                </button>
                <button className="delete-post" disabled={busy} onClick={() => void remove()}>
                  글 삭제
                </button>
                {LANGS.filter(
                  (lang) =>
                    lang !== langOf(post.id) &&
                    !rows.some((row) => row.id === `${lang}/${post.id.split("/")[1]}`),
                ).map((lang) => (
                  <button
                    key={lang}
                    disabled={busy}
                    onClick={() => void open(post.id, lang)}
                  >
                    {LANG_NAMES[lang]} 번역본 만들기
                  </button>
                ))}
                <a
                  href={`${base}${previewPath(post.id)}`}
                  target="_blank"
                  rel="noreferrer"
                  onClick={async (e) => {
                    e.preventDefault();
                    if (await save())
                      window.open(`${base}${previewPath(post.id)}`, "_blank", "noopener");
                  }}
                >
                  미리보기 ↗
                </a>
              </div>
              <div className="post-head">
                <p className="post-category">
                  {CATEGORY_LABELS[post.metadata.category][langOf(post.id)]}
                  {post.metadata.draft !== false && <em className="draft-badge">초안</em>}
                  {post.metadata.pinned && <em className="pinned-badge">고정</em>}
                </p>
                <textarea
                  className="title-input"
                  rows={1}
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                  aria-label="제목"
                  placeholder="제목"
                  disabled={busy}
                  value={post.metadata.title}
                  onChange={(e) => metadata("title", e.target.value.replace(/\s*\n\s*/g, " "))}
                />
                <textarea
                  className="description-input"
                  rows={1}
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                  aria-label="설명"
                  placeholder="한 줄 설명 (검색·RSS·OG에 쓰여요)"
                  disabled={busy}
                  value={post.metadata.description}
                  onChange={(e) => metadata("description", e.target.value.replace(/\s*\n\s*/g, " "))}
                />
              </div>
              <fieldset disabled={busy}>
                <legend>글 정보</legend>
                <div className="metadata-row">
                  <label>
                    카테고리
                    <select
                      value={post.metadata.category}
                      onChange={(e) => metadata("category", e.target.value)}
                    >
                      {CATEGORY_KEYS.map((key) => (
                        <option key={key} value={key}>
                          {CATEGORY_LABELS[key][langOf(post.id)]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    작성일
                    <input
                      type="date"
                      value={String(post.metadata.pubDate).slice(0, 10)}
                      onChange={(e) => metadata("pubDate", e.target.value)}
                    />
                  </label>
                  <label>
                    태그 (쉼표로 구분)
                    <input
                      value={post.metadata.tags.join(",")}
                      onChange={(e) =>
                        metadata("tags", e.target.value.split(","))
                      }
                    />
                  </label>
                  <label className="draft">
                    <input
                      type="checkbox"
                      checked={post.metadata.draft !== false}
                      onChange={(e) => metadata("draft", e.target.checked)}
                    />{" "}
                    초안으로 보관
                  </label>
                  <label className="draft">
                    <input
                      type="checkbox"
                      checked={post.metadata.pinned === true}
                      onChange={(e) => metadata("pinned", e.target.checked)}
                    />{" "}
                    홈에 고정
                  </label>
                </div>
                <div className="metadata-row">
                  <label>
                    시리즈 (선택)
                    <input
                      placeholder="비워 두면 시리즈 아님"
                      value={post.metadata.series ?? ""}
                      onChange={(e) => {
                        const series = e.target.value;
                        const m = post.metadata;
                        // 이름과 순서는 함께 있어야 하므로 한쪽에 맞춰 다른 쪽을 채우거나 비웁니다.
                        change({
                          ...post,
                          metadata: {
                            ...m,
                            series,
                            seriesOrder: series.trim() ? (m.seriesOrder ?? 1) : null,
                          },
                        });
                      }}
                    />
                  </label>
                  <label>
                    시리즈 순서
                    <input
                      type="number"
                      min={1}
                      step={1}
                      disabled={!post.metadata.series?.trim()}
                      value={post.metadata.seriesOrder ?? ""}
                      onChange={(e) =>
                        metadata(
                          "seriesOrder",
                          e.target.value === "" ? null : Number(e.target.value),
                        )
                      }
                    />
                  </label>
                </div>
              </fieldset>
              <div className="mode-bar">
                <strong>본문</strong>
                <button
                  onClick={() => {
                    if (!source || !specialMDX(post.body)) {
                      setSource(!source);
                      setEditorKey((k) => k + 1);
                    } else
                      setError(
                        "커스텀 MDX 문법이 있어 소스 모드로 편집해야 합니다.",
                      );
                  }}
                >
                  {source ? "WYSIWYG로 전환" : "소스 편집"}
                </button>
              </div>
              {source ? (
                <>
                  <p className="hint">
                    MDX 컴포넌트와 import가 포함된 글은 원문을 보존하며
                    편집합니다.
                  </p>
                  <textarea
                    className="source-editor"
                    aria-label="MDX 본문"
                    value={post.body}
                    onChange={(e) => change({ ...post, body: e.target.value })}
                    spellCheck={false}
                  />
                </>
              ) : (
                <MDXEditor
                  key={`${post.id}-${editorKey}`}
                  markdown={post.body}
                  className={dark ? "dark-theme" : ""}
                  contentEditableClassName="writing-area prose"
                  onChange={(body, initial) => {
                    if (!initial && current.current)
                      change({ ...current.current, body });
                  }}
                  onError={() => {
                    setSource(true);
                    setError(
                      "이 문법은 소스 편집으로 열었습니다. 원문은 유지됩니다.",
                    );
                  }}
                  plugins={[
                    headingsPlugin(),
                    listsPlugin(),
                    quotePlugin(),
                    thematicBreakPlugin(),
                    linkPlugin(),
                    linkDialogPlugin(),
                    imagePlugin(),
                    tablePlugin(),
                    codeBlockPlugin({ defaultCodeBlockLanguage: "text" }),
                    codeMirrorPlugin({
                      codeBlockLanguages: {
                        text: "Text",
                        js: "JavaScript",
                        ts: "TypeScript",
                        tsx: "TSX",
                        css: "CSS",
                        html: "HTML",
                        json: "JSON",
                        bash: "Bash",
                        python: "Python",
                      },
                    }),
                    toolbarPlugin({
                      toolbarContents: () => (
                        <>
                          <UndoRedo />
                          <Separator />
                          <BlockTypeSelect />
                          <BoldItalicUnderlineToggles />
                          <ListsToggle />
                          <Separator />
                          <CreateLink />
                          <InsertImage />
                          <InsertTable />
                          <InsertCodeBlock />
                        </>
                      ),
                    }),
                  ]}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
