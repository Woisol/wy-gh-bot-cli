import type { Octokit, RestEndpointMethodTypes } from "@octokit/rest";
import { splitRepo } from "./args.js";
import { buildCommentBody, hasMarker, markerKey } from "./marker.js";

export type ItemKind = "issue" | "pull";

type IssueComment = RestEndpointMethodTypes["issues"]["listComments"]["response"]["data"][number];
type AppIdentity = { id: number; botLogin: string };

export interface CommentTarget {
  octokit: Octokit;
  identity: AppIdentity;
  repo: string;
  number: number;
}

function isFromApp(comment: IssueComment, identity: AppIdentity): boolean {
  return comment.user?.type === "Bot" &&
    comment.user.login.toLowerCase() === identity.botLogin.toLowerCase() &&
    (!comment.performed_via_github_app || comment.performed_via_github_app.id === identity.id);
}

function commentPages({ octokit, repo, number }: CommentTarget) {
  const { owner, name } = splitRepo(repo);
  return octokit.paginate.iterator(octokit.rest.issues.listComments, {
    owner, repo: name, issue_number: number, per_page: 100,
  });
}

/** issue 与 PR 的会话区共用 issues/{n}/comments。查重与发送之间应串行调用。 */
export async function postComment(input: CommentTarget & { body: string; dedupeKey: string }) {
  const { octokit, repo, number, identity, body, dedupeKey } = input;
  const finalBody = buildCommentBody(body, dedupeKey);
  for await (const page of commentPages(input)) {
    if (page.data.some((c) => isFromApp(c, identity) && hasMarker(c.body ?? "", dedupeKey))) {
      return { skipped: true } as const;
    }
  }

  const { owner, name } = splitRepo(repo);
  const { data } = await octokit.rest.issues.createComment({
    owner, repo: name, issue_number: number, body: finalBody,
  });
  return { skipped: false, htmlUrl: data.html_url, author: data.user?.login ?? "(未知)" } as const;
}

/** 列出当前 App 发出的所有带 CLI 标记的会话区评论。 */
export async function listMyComments(target: CommentTarget) {
  const comments: { id: number; body: string }[] = [];
  for await (const page of commentPages(target)) {
    for (const c of page.data) {
      if (isFromApp(c, target.identity) && c.body && markerKey(c.body)) {
        comments.push({ id: c.id, body: c.body });
      }
    }
  }
  return comments;
}
