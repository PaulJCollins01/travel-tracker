const EMPTY = { version: 1, places: [] };

export class ConflictError extends Error {
  constructor(message = "The file changed on the server") {
    super(message);
    this.name = "ConflictError";
  }
}

const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
// Avoid spreading every byte as a separate call argument
// (`String.fromCharCode(...bytes)`) — that blows the JS engine's call-stack
// argument limit once the payload is large enough (~942 bytes worth of args
// in practice). Building the string incrementally via Array.from's mapper has
// no such ceiling.
const encode = (str) => btoa(Array.from(new TextEncoder().encode(str), (b) => String.fromCharCode(b)).join(""));

// Best-effort read of a JSON error body. GitHub error responses are usually
// JSON, but a body-parsing failure here must never mask the real HTTP error
// with something less informative — fall back to an empty object, and tell
// the caller the parse failed so it can be told apart from a body that
// genuinely parsed to `{}`.
async function readBody(res) {
  try {
    return { body: await res.json(), unreadable: false };
  } catch {
    return { body: {}, unreadable: true };
  }
}

export function createGithubAdapter({ owner, repo, path, token, branch = "main", fetchFn = fetch }) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  };

  // 403 covers both a bad/expired token AND rate limiting; conflating them
  // misdirects the user and, if ever treated as a conflict, would make the
  // store retry-loop hammer an already-limited API. Rate limiting is a hard
  // failure like any other 403/401 that isn't a sha conflict — just with an
  // accurate message.
  async function tokenOrRateLimitError(res) {
    const remaining = typeof res.headers?.get === "function" ? res.headers.get("x-ratelimit-remaining") : null;
    const { body } = await readBody(res);
    const rateLimited = remaining === "0" || /rate limit/i.test(body?.message ?? "");
    if (rateLimited) {
      return new Error("GitHub rate limit exceeded. Try again later.");
    }
    return new Error("GitHub rejected the token. Check it hasn't expired.");
  }

  return {
    async load() {
      const res = await fetchFn(`${url}?ref=${branch}`, { headers });
      if (res.status === 404) return { doc: structuredClone(EMPTY), revision: null };
      if (res.status === 401 || res.status === 403) {
        throw await tokenOrRateLimitError(res);
      }
      if (!res.ok) throw new Error(`GitHub load failed: ${res.status}`);

      const body = await res.json();
      // GitHub's Contents API refuses to return file content over 1 MB: it
      // responds 200 with `encoding: "none"` and `content: ""` (size still
      // populated) instead of erroring. Left unchecked, that empty content
      // hits JSON.parse below and dies with a cryptic "Unexpected end of
      // JSON input" that gives the user no idea what actually happened.
      // Detect it explicitly and say what's wrong instead.
      const oversize = body.encoding === "none" || (!body.content && (body.size ?? 0) > 0);
      if (oversize) {
        throw new Error(
          "This file is larger than the 1 MB limit GitHub's Contents API can return. " +
            "Shrink the data file, or switch to the Git Data (blobs) API / Git LFS to load it."
        );
      }
      return { doc: JSON.parse(decode(body.content)), revision: body.sha };
    },

    async save(doc, revision) {
      const res = await fetchFn(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Update places",
          branch,
          content: encode(JSON.stringify(doc)),
          ...(revision ? { sha: revision } : {}),
        }),
      });

      // 409/412 mean another device wrote first. The store merges and retries.
      if (res.status === 409 || res.status === 412) throw new ConflictError();
      if (res.status === 422) {
        // The first-write race: two devices both load() a not-yet-existing
        // file, both get 404 -> revision null, both PUT with no sha. The
        // loser gets a 422 "sha wasn't supplied" here, not a 409/412 — but it
        // means exactly the same thing (the file changed under us) and must
        // be treated as a conflict so the store re-loads (getting the real
        // sha), merges, and retries instead of hard-failing forever.
        //
        // Two things make that classification unreliable if we only look at
        // the message text:
        //  - An unreadable body (e.g. a corporate proxy swaps in an HTML
        //    error page) makes `readBody` fall back to `{}`, missing the sha
        //    text entirely and reinstating this same first-write-race bug
        //    through a different door.
        //  - `revision == null` means we sent the PUT with no sha at all; a
        //    422 in that situation is only ever the file already existing
        //    (nothing else about a sha-less write can be "invalid"), so it's
        //    a conflict regardless of what the body says or whether it could
        //    be read. The store bounds retries at 3, so guessing conflict
        //    here is cheap; guessing wrong the other way strands the device.
        // A message match is still worth keeping for the case where we DID
        // send a sha and the response mentions it (e.g. a sha mismatch), but
        // it must be a real word "sha", not a substring of an unrelated word
        // like "Shanghai" or "shall".
        const { body, unreadable } = await readBody(res);
        const mentionsSha = /"sha" wasn't supplied|\bsha\b/i.test(body?.message ?? "");
        if (unreadable || revision == null || mentionsSha) throw new ConflictError();
        throw new Error(`GitHub save failed: ${res.status}`);
      }
      if (res.status === 401 || res.status === 403) {
        throw await tokenOrRateLimitError(res);
      }
      if (!res.ok) throw new Error(`GitHub save failed: ${res.status}`);

      const body = await res.json();
      return body.content.sha;
    },
  };
}
