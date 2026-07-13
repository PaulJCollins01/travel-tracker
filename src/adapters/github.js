const EMPTY = { version: 1, places: [] };

export class ConflictError extends Error {
  constructor(message = "The file changed on the server") {
    super(message);
    this.name = "ConflictError";
  }
}

const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
const encode = (str) => btoa(String.fromCharCode(...new TextEncoder().encode(str)));

export function createGithubAdapter({ owner, repo, path, token, fetchFn = fetch }) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  };

  return {
    async load() {
      const res = await fetchFn(`${url}?ref=main`, { headers });
      if (res.status === 404) return { doc: structuredClone(EMPTY), revision: null };
      if (res.status === 401 || res.status === 403) {
        throw new Error("GitHub rejected the token. Check it hasn't expired.");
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
          content: encode(JSON.stringify(doc, null, 2)),
          ...(revision ? { sha: revision } : {}),
        }),
      });

      // 409/412 mean another device wrote first. The store merges and retries.
      if (res.status === 409 || res.status === 412) throw new ConflictError();
      if (res.status === 401 || res.status === 403) {
        throw new Error("GitHub rejected the token. Check it hasn't expired.");
      }
      if (!res.ok) throw new Error(`GitHub save failed: ${res.status}`);

      const body = await res.json();
      return body.content.sha;
    },
  };
}
