import { useEffect, useState } from "react";
import { cardStyle, fps, systemCardStyle } from "./model";
import type { CardAsset, CardStyle, Clip } from "./model";
import { Title } from "./TimelinePreview";

export function styleFields(data: FormData) {
  return {
    family: data.get("family"),
    size: Number(data.get("size")),
    weight: data.get("weight"),
    subtitleSize: Number(data.get("subtitleSize")),
    italic: data.has("italic"),
    color: data.get("color"),
    subtitleColor: data.get("subtitleColor"),
    background: data.get("background"),
  };
}

export function readCard(data: FormData) {
  const start = data.has("fadeIn");
  const end = data.has("fadeOut");
  return {
    card: String(data.get("card")).trim(),
    subtitle: String(data.get("subtitle")).trim() || undefined,
    cardStyle: styleFields(data),
    fade: start === end ? start : start ? "in" : "out",
    frames: Number(data.get("frames")),
    cardTiming: {
      fadeFrames: Number(data.get("fadeFrames")),
      leadFrames: Number(data.get("leadFrames")),
      tailFrames: Number(data.get("tailFrames")),
    },
  };
}

type Face = { text: string; subtitle?: string; style?: CardStyle; portrait?: boolean };

// Lightweight thumbnails and browser sample. Desktop previews use the export renderer.
export function CardFace({ text, subtitle, style = systemCardStyle, portrait = false }: Face) {
  return (
    <div
      style={{ background: style.background }}
      className="grid size-full place-items-center overflow-hidden text-center [container-type:size]"
    >
      <div
        className="w-4/5 whitespace-pre-line wrap-anywhere leading-tight"
        style={{
          fontFamily: style.family === "System" ? "system-ui" : style.family,
          fontSize: (style.size * 100) / (portrait ? 1080 : 1920) + "cqw",
          fontWeight: { Regular: 400, Semibold: 600, Bold: 700 }[style.weight],
          fontStyle: style.italic ? "italic" : "normal",
          color: style.color,
        }}
      >
        {text}
        {subtitle && (
          <div
            className="mt-[0.6em] font-normal"
            style={{ color: style.subtitleColor, fontSize: style.subtitleSize / style.size + "em" }}
          >
            {subtitle}
          </div>
        )}
      </div>
    </div>
  );
}

function CardPreview({
  session,
  text,
  subtitle,
  style,
  portrait = false,
}: Face & { session?: string }) {
  const [preview, setPreview] = useState({ text, subtitle, style });
  useEffect(() => {
    if (session) {
      const timer = setTimeout(() => setPreview({ text, subtitle, style }), 200);
      return () => clearTimeout(timer);
    }
  }, [session, text, subtitle, style]);
  return (
    <figure className="grid content-center justify-items-center gap-2">
      <figcaption className="text-(--dim)">Preview · {portrait ? "9:16" : "16:9"}</figcaption>
      <div className={"card-preview " + (portrait ? "portrait" : "landscape")}>
        {session ? (
          <Title
            drafting
            id={session}
            text={preview.text}
            subtitle={preview.subtitle}
            cardStyle={preview.style}
            portrait={portrait}
          />
        ) : (
          <CardFace text={text} subtitle={subtitle} style={style} portrait={portrait} />
        )}
      </div>
    </figure>
  );
}

export function CardFields({
  initial,
  defaults = systemCardStyle,
  defaultsOnly = false,
  portrait,
  session,
}: {
  initial?: CardAsset | Clip;
  defaults?: CardStyle;
  defaultsOnly?: boolean;
  portrait: boolean;
  session?: string;
}) {
  const [text, setText] = useState(initial?.card ?? "");
  const [subtitle, setSubtitle] = useState(initial?.subtitle ?? "");
  const [style, setStyle] = useState(
    initial?.cardStyle ??
      (initial
        ? { ...systemCardStyle, family: "Arial" as const, background: "#151824" }
        : defaults),
  );
  const fade = initial?.fade ?? true;
  return (
    <div className="card-fields grid items-center gap-6">
      <div>
        {!defaultsOnly && (
          <>
            <label>
              {initial ? "Card title" : "Card text"}
              <textarea
                name="card"
                rows={2}
                required
                maxLength={160}
                placeholder="Enter text…"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <label>
              Subtitle (optional)
              <input
                name="subtitle"
                maxLength={160}
                placeholder="Enter subtitle…"
                value={subtitle}
                onChange={(event) => setSubtitle(event.target.value)}
              />
            </label>
          </>
        )}
        <div
          onChange={(event) => {
            const form = event.currentTarget.closest("form");
            if (form) {
              const next = cardStyle.safeParse(styleFields(new FormData(form)));
              if (next.success) {
                setStyle(next.data);
              }
            }
          }}
        >
          <div className="grid grid-cols-[1fr_8rem_auto] items-end gap-3">
            <label>
              Font
              <select name="family" defaultValue={style.family}>
                {cardStyle.shape.family.options.map((family) => (
                  <option key={family}>{family}</option>
                ))}
              </select>
            </label>
            <label>
              Weight
              <select name="weight" defaultValue={style.weight}>
                {cardStyle.shape.weight.options.map((weight) => (
                  <option key={weight}>{weight}</option>
                ))}
              </select>
            </label>
            <label className="pb-3">
              <input name="italic" type="checkbox" defaultChecked={style.italic} /> Italic
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label>
              Heading (px)
              <input
                name="size"
                type="number"
                min={12}
                max={240}
                required
                defaultValue={style.size}
              />
            </label>
            <label>
              Subheading (px)
              <input
                name="subtitleSize"
                type="number"
                min={8}
                max={240}
                required
                defaultValue={style.subtitleSize}
              />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <label>
              Title color
              <input name="color" type="color" defaultValue={style.color} />
            </label>
            <label>
              Subtitle color
              <input name="subtitleColor" type="color" defaultValue={style.subtitleColor} />
            </label>
            <label>
              Background
              <input name="background" type="color" defaultValue={style.background} />
            </label>
          </div>
        </div>
        {!defaultsOnly && (
          <>
            <div className="flex items-end justify-between">
              <label>
                Duration (frames at {fps} fps)
                <input
                  name="frames"
                  required
                  type="number"
                  min="1"
                  defaultValue={initial?.frames ?? 3 * fps}
                />
              </label>
              <div className="flex gap-4 pb-3 whitespace-nowrap">
                <label>
                  <input
                    name="fadeIn"
                    type="checkbox"
                    defaultChecked={fade === true || fade === "in"}
                  />{" "}
                  Fade in
                </label>
                <label>
                  <input
                    name="fadeOut"
                    type="checkbox"
                    defaultChecked={fade === true || fade === "out"}
                  />{" "}
                  Fade out
                </label>
              </div>
            </div>
            <details className="text-(--dim)">
              <summary className="cursor-pointer">Fade timing (frames)</summary>
              <div className="mt-2 grid grid-cols-3 gap-3">
                <label>
                  Fade length
                  <input
                    name="fadeFrames"
                    type="number"
                    min="1"
                    max="300"
                    required
                    defaultValue={initial?.cardTiming?.fadeFrames ?? 9}
                  />
                </label>
                <label>
                  Before fade in
                  <input
                    name="leadFrames"
                    type="number"
                    min="0"
                    max="300"
                    required
                    defaultValue={initial?.cardTiming?.leadFrames ?? 0}
                  />
                </label>
                <label>
                  After fade out
                  <input
                    name="tailFrames"
                    type="number"
                    min="0"
                    max="300"
                    required
                    defaultValue={initial?.cardTiming?.tailFrames ?? 0}
                  />
                </label>
              </div>
            </details>
          </>
        )}
      </div>
      <CardPreview
        session={session}
        text={text.trim() || "Title"}
        subtitle={defaultsOnly ? "Subtitle" : subtitle.trim() || undefined}
        style={style}
        portrait={portrait}
      />
    </div>
  );
}
