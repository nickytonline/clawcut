import type { EditorReply } from "./model";

export function WebSources({
  data,
  draft,
  disabled,
}: {
  data: NonNullable<EditorReply["web"]>;
  draft: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <section aria-label="Web sources" className="message break-words">
      <strong>{data.title || new URL(data.url).hostname}</strong>
      <p className="text-xs text-zinc-400">{data.url}</p>
      {data.text && (
        <details>
          <summary className="cursor-pointer">Page text</summary>
          <p className="max-h-64 overflow-auto select-text" tabIndex={0}>
            {data.text}
          </p>
        </details>
      )}
      {(
        [
          ["Media", data.assets],
          ["Links", data.links],
        ] as const
      ).map(
        ([heading, rows]) =>
          rows.length > 0 && (
            <details key={heading} open={heading === "Links" && !data.assets.length}>
              <summary className="cursor-pointer">
                {heading} · {rows.length}
              </summary>
              <ul className="max-h-64 overflow-auto">
                {rows.map((row) => {
                  const asset = "kind" in row;
                  const prompt = (asset ? "Import web asset " : "Read ") + row.url;
                  return (
                    <li className="mt-2 border-t border-zinc-700 pt-2" key={row.url}>
                      {row.label && <p>{row.label}</p>}
                      <p className="select-text text-xs text-zinc-400">{row.url}</p>
                      {row.allowed ? (
                        <button
                          type="button"
                          className="soft mt-1"
                          disabled={disabled || prompt.length > 1500}
                          onClick={() => draft(prompt)}
                        >
                          {asset ? "Draft import" : "Draft page request"}
                        </button>
                      ) : (
                        <p className="text-xs">
                          Allow {new URL(row.url).hostname} in Project Settings → Network to use
                          this link.
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          ),
      )}
    </section>
  );
}
