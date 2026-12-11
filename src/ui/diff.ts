/**
 * Diff viewing (upstream `po` / `mo` / `ft` and friends).
 *
 * session.diff returns unified diff text. The VS Code diff editor needs two documents: left (before)
 * and right (after). Two things happen here:
 *
 * 1. a read-only virtual document scheme `opencode-diff:` carries the patched content;
 * 2. unified diffs are applied forwards and backwards:
 * before = apply the patch in reverse to the current file content
 * after = apply the patch forwards to the current file content
 *
 * Why: the agent edits real files on disk while the session only records patch text. The original
 * implementation works the same way (read the current file, apply the patch in one direction).
 */
/**
 * 差异查看（对应上游 `po` / `mo` / `ft` 等一组函数）。
 *
 * OpenCode 的 session.diff 返回的是 unified diff 文本。VS Code 的 diff 编辑器需要
 * 两个「文档」：左侧（修改前）与右侧（修改后）。这里做两件事：
 *
 *   1. 注册只读虚拟文档协议 `opencode-diff:`，用它承载「补丁应用后的内容」；
 *   2. 实现 unified diff 的正向/反向应用：
 *        before = 对当前文件内容反向应用补丁
 *        after  = 对当前文件内容正向应用补丁
 *
 * 为什么这样做：agent 改动的是磁盘上的真实文件，会话记录里只有补丁文本。
 * 逆向原实现后确认它也是这个思路（读取当前文件 + 方向性应用补丁）。
 */
import * as vscode from "vscode";
import * as path from "node:path";
import { errorMessage, log } from "../core/logger";

export const DIFF_SCHEME = "opencode-diff";

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** Parse a unified diff (git header lines are ignored) */
/** 解析 unified diff（忽略 git 的 header 行） */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    // --- / +++ / diff --git and other headers
    if (!current) continue; // --- / +++ / diff --git 等头部
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    current.lines.push(line);
  }
  return hunks;
}

/**
 * Apply a patch.
 * @param source current text on disk
 * @param patch unified diff
 * @param reverse true applies the patch backwards (used to build the before side)
 * @returns patched text; throws when the context does not match
 */
/**
 * 应用补丁。
 * @param source 当前磁盘上的文本
 * @param patch  unified diff
 * @param reverse true 表示反向应用（用于构造「修改前」）
 * @returns 应用后的文本；上下文对不上则抛错
 */
export function applyPatch(source: string, patch: string, reverse = false): string {
  const hunks = parsePatch(patch);
  if (hunks.length === 0) return source;

  const sourceLines = source.split(/\r?\n/);
  const output: string[] = [];
  // read position in the source file (0-based)
  let cursor = 0; // 源文件读取位置（0-based）

  for (const hunk of hunks) {
    // unified diff line numbers are 1-based; reverse application uses newStart
    // unified diff 的行号从 1 开始；反向应用时用 newStart
    const start = (reverse ? hunk.newStart : hunk.oldStart) - 1;
    if (start < cursor) log.debug("overlapping hunks in patch");
    while (cursor < start && cursor < sourceLines.length) output.push(sourceLines[cursor++]);

    for (const raw of hunk.lines) {
      const marker = raw[0];
      const text = raw.slice(1);
      const isAdd = marker === "+";
      const isRemove = marker === "-";
      // swap + / - when applying in reverse
      // 反向应用时 + / - 互换
      const expectSource = reverse ? isAdd : isRemove;
      const emit = reverse ? isRemove : isAdd;

      if (expectSource) {
        if (sourceLines[cursor] !== text) {
          throw new Error(`patch does not apply at line ${cursor + 1}: "${sourceLines[cursor] ?? ""}" != "${text}"`);
        }
        cursor++;
      } else if (emit) {
        output.push(text);
      } else {
        // context line
        // 上下文行
        if (sourceLines[cursor] !== text) {
          throw new Error(`patch context mismatch at line ${cursor + 1}`);
        }
        output.push(text);
        cursor++;
      }
    }
  }
  while (cursor < sourceLines.length) output.push(sourceLines[cursor++]);
  return output.join("\n");
}

/** Virtual document content provider: the uri carries side, path and base64 session information */
/** 虚拟文档内容提供者：uri 里带 side/路径/base64 的会话信息 */
export class DiffDocumentProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = DIFF_SCHEME;
  private readonly cache = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.cache.get(uri.toString()) ?? "";
  }

  /** Register a piece of content and return its uri */
  /** 登记一份内容并返回其 uri */
  create(side: "before" | "after", fileName: string, content: string, meta: unknown): vscode.Uri {
    const query = Buffer.from(JSON.stringify(meta)).toString("base64url");
    const uri = vscode.Uri.from({
      scheme: DIFF_SCHEME,
      path: `/${side}/${fileName.replace(/^\/+/, "")}`,
      query,
    });
    this.cache.set(uri.toString(), content);
    return uri;
  }

  dispose(): void {
    this.cache.clear();
    this.emitter.dispose();
  }
}

export interface FilePatch {
  file: string;
  patch: string;
  before?: string;
  after?: string;
}

/** Minimum context needed to read a virtual document */
/** 读取虚拟文档所需的最少上下文 */
export interface DiffContext {
  directory: string;
  sessionID: string;
}

/**
 * Open a single-file diff.
 * @param file entry returned by session.diff; when the server already provides before/after text it is used as
 * is
 */
/**
 * 打开单文件 diff。
 * @param file   session.diff 返回的文件项；若服务端已给出 before/after 文本则直接用
 */
export async function openFileDiff(
  provider: DiffDocumentProvider,
  ctx: DiffContext,
  file: FilePatch,
  preview = true,
): Promise<void> {
  const absolute = path.isAbsolute(file.file) ? file.file : path.join(ctx.directory, file.file);
  const label = path.basename(absolute);

  let current = "";
  try {
    current = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(absolute))).toString("utf8");
  } catch {
    // The file may be gone: both sides degrade to empty / patch content
    // 文件可能已被删除：两侧都退化为空/补丁内容
  }

  let before = file.before;
  let after = file.after;
  if (before === undefined || after === undefined) {
    try {
      before = applyPatch(current, file.patch, true);
    } catch (error) {
      log.debug(`reverse patch failed for ${file.file}: ${errorMessage(error)}`);
      before = "";
    }
    try {
      after = applyPatch(current, file.patch, false);
    } catch {
      after = current;
    }
  }

  const meta = { session: ctx.sessionID, directory: ctx.directory };
  const left = provider.create("before", file.file, before, meta);
  const right = provider.create("after", file.file, after, meta);

  await vscode.commands.executeCommand(
    "vscode.diff",
    left,
    right,
    `${label} (OpenCode${preview ? " preview" : ""})`,
    { preview },
  );
}

/** When a session touched several files, ask the user which one to open */
/** 会话有多个改动文件时，先让用户挑一个 */
export async function openSessionDiff(
  provider: DiffDocumentProvider,
  ctx: DiffContext,
  files: FilePatch[],
): Promise<void> {
  if (files.length === 0) {
    void vscode.window.showInformationMessage("OpenCode: this session has no file changes.");
    return;
  }
  if (files.length === 1) {
    await openFileDiff(provider, ctx, files[0]);
    return;
  }
  const picked = await vscode.window.showQuickPick(
    files.map((file) => ({
      label: path.basename(file.file),
      description: file.file,
      file,
    })),
    { title: `OpenCode: ${files.length} changed files` },
  );
  if (picked) await openFileDiff(provider, ctx, picked.file);
}
