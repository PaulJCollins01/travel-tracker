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
// with something less informative — fall back to an empty object.
async function readBody(res) {
  try {
    return await res.json();
  } catch {
    return {};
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
    const body = await readBody(res);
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
      return { doc: JSON.parse(decode(body.content)), revision: body.sha };
    },

    async save(doc, revision) {
      const res = await fetchFn(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Update places",
          branch,
          content: encode(JSON.stringify(doc, null, 2)),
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
        const body = await readBody(res);
        if (/sha/i.test(body?.message ?? "")) throw new ConflictError();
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
