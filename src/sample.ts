import { empty } from "./model";
import type { Project, Asset } from "./model";
export function sample(): Project {
  const assets: Array<Asset> = [
    "Dashboard.mov",
    "Projects.mov",
    "Insights.mov",
    "Settings.mov",
    "Voiceover.wav",
    "Daybreak.mp3",
  ].map((name, i) => ({
    id: "a" + i,
    name,
    path: "media/a" + i + "." + name.split(".")[1],
    frames: [360, 240, 300, 180, 1080, 1080][i],
    kind: i < 4 ? "video" : "audio",
    width: i < 4 ? 1920 : 0,
    height: i < 4 ? 1080 : 0,
    audio: i >= 4,
    peaks:
      i < 4
        ? []
        : Array.from(
            { length: 600 },
            (_, j) =>
              0.07 +
              0.92 *
                Math.abs(Math.sin(j * 61.3) * Math.cos(j * 0.115 + i)) *
                (i === 4 ? Math.pow(Math.abs(Math.sin(j * 0.051)), 0.55) : 0.65),
          ),
  }));
  return {
    ...empty("Orbit product tour"),
    assets,
    clips: assets.map((a, i) => ({
      id: "c" + i,
      asset: a.id,
      track: i < 4 ? "video" : i === 4 ? "voice" : "music",
      frames: a.frames,
      offset: 0,
      start: 0,
      layout: "fit",
      fade: false,
      muted: false,
    })),
    notes: [
      {
        id: "n1",
        text: "Hold on the revenue chart before moving to Projects.",
        at: 240,
        status: "open",
      },
      { id: "n2", text: "Check the narration timing here.", at: 705, status: "open" },
    ],
    markers: [
      { id: "b1", at: 360, kind: "beat", text: "Projects" },
      { id: "b2", at: 600, kind: "beat", text: "Insights" },
    ],
  };
}

function screen(i: number) {
  const title = ["Overview", "Projects", "Insights", "Settings"][i];
  const accent = ["#6454ef", "#07968b", "#eb6952", "#735bd6"][i];
  const label = (x: number, y: number, t: string, size = 14, color = "#73798a", weight = 500) =>
    '<text x="' +
    x +
    '" y="' +
    y +
    '" font-family="Arial,sans-serif" font-size="' +
    size +
    '" fill="' +
    color +
    '" font-weight="' +
    weight +
    '">' +
    t +
    "</text>";
  const rect = (x: number, y: number, w: number, h: number, r: number, color: string) =>
    '<rect x="' +
    x +
    '" y="' +
    y +
    '" width="' +
    w +
    '" height="' +
    h +
    '" rx="' +
    r +
    '" fill="' +
    color +
    '"/>';
  const line =
    "M393 475 Q409 452 428 462 T470 450 T512 453 T553 423 T591 426 T640 402 T689 405 T737 374 T790 381 T839 360 T883 363 T936 338 T970 344 T1018 318 T1088 300";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
 <defs>
 <linearGradient id="wall" x2="0.85" y2="1"><stop stop-color="${["#3634bb", "#06505d", "#af3052", "#311958"][i]}"/><stop offset=".44" stop-color="${["#8682fe", "#24b8b3", "#ff9b75", "#9977ef"][i]}"/><stop offset=".75" stop-color="#ffd2dc"/><stop offset="1" stop-color="#ffc4ac"/></linearGradient>
 <linearGradient id="fold" x1=".1" x2=".85" y2=".4"><stop stop-color="#17166d"/><stop offset=".35" stop-color="${accent}"/><stop offset=".65" stop-color="#9695ff"/><stop offset="1" stop-color="#ffd8e8"/></linearGradient>
 <linearGradient id="shade" x2=".95" y2=".1"><stop stop-color="${accent}"/><stop offset=".5" stop-color="#4140bf"/><stop offset="1" stop-color="#17174f"/></linearGradient>
 <linearGradient id="area" x2="0" y2="1"><stop stop-color="${accent}" stop-opacity=".42"/><stop offset="1" stop-color="${accent}" stop-opacity=".02"/></linearGradient>
 <filter id="shadow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="26"/></filter>
 </defs>
 <rect width="1280" height="720" fill="url(#wall)"/>
 <path fill="url(#fold)" d="M0 485Q200 165 387 125T840 0H0Z"/>
 <path fill="url(#fold)" d="M0 720V608C80 310 363 313 588 237S961 0 961 0H1120C750 403 450 145 310 720Z"/>
 <path fill="url(#fold)" d="M0 720C397 616 371 364 773 370S1128 270 1280 100V720Z"/>
 <path fill="url(#shade)" d="M229 720C474 602 577 511 923 529Q1177 538 1280 314V720Z"/>
 <path fill="url(#fold)" d="M650 720Q800 606 1029 616T1280 463V720Z"/>
 <rect x="113" y="98" width="1054" height="572" rx="22" filter="url(#shadow)" opacity=".38"/>
 ${rect(113, 68, 1054, 584, 17, "#fbfbfe")}${rect(114, 69, 190, 581, 16, "#f1f2f8")}${rect(288, 69, 20, 580, 0, "#f1f2f8")}
 ${["#ff645e", "#febc38", "#29c83f"].map((k, j) => rect(135 + j * 19, 88, 11, 11, 6, k)).join("")}
 <g transform="translate(156 143) rotate(-38)" stroke="${accent}" fill="none" stroke-width="5"><circle r="14"/><ellipse rx="23" ry="7"/></g>
 ${label(187, 151, "Orbit", 25, "#191d33", 700)}
 ${["Overview", "Projects", "Insights", "Settings"].map((t, j) => (j === i ? rect(125, 184 + j * 43, 170, 38, 7, "#e4e3fa") : "") + '<g stroke="' + (i === j ? accent : "#767c90") + '" fill="none" stroke-width="1.7" transform="translate(144 ' + (196 + j * 43) + ')">' + ['<path d="M0 0h6v6H0zM10 0h6v6h-6zM0 10h6v6H0zM10 10h6v6h-6z"/>', '<path d="M0 1h7l2 3h8v11H0z"/>', '<path d="M1 16V9M8 16V1M15 16V5"/>', '<circle cx="8" cy="8" r="8"/><circle cx="8" cy="8" r="3"/>'][j] + "</g>" + label(175, 209 + j * 43, t, 15, i === j ? accent : "#5c6176", 600)).join("")}
 ${label(146, 396, "WORKSPACE", 11, "#818599", 700)}
 ${["Design", "Engineering", "Marketing"].map((t, j) => rect(146, 423 + j * 37, 11, 11, 3, ["#7272fa", "#46bfab", "#ed9855"][j]) + label(173, 434 + j * 37, t)).join("")}
 ${rect(139, 590, 32, 32, 17, accent)}${label(149, 612, "A", 16, "white", 700)}${label(182, 612, "Alex Morgan", 14, "#39394e", 600)}
 ${label(347, 135, title, 30, "#1d1c31", 700)}${rect(977, 101, 150, 40, 8, "#ececf5")}${label(997, 126, "Last 30 days   ⌄", 15, "#484962", 600)}
 ${["Total revenue", "Active users", "Conversion rate"].map((t, j) => '<g transform="translate(' + (347 + j * 266) + ' 172)"><rect width="249" height="118" rx="12" fill="white" stroke="#e1e2ed"/>' + label(19, 32, t, 15) + label(19, 81, ["$48,250", "12,846", "6.84%"][j], 31, "#1d2032", 700) + rect(158, 56, 76, 27, 14, "#e5f8f0") + label(168, 74, ["↗ 18.6%", "↗ 12.4%", "↗ 4.2%"][j], 13, "#138968", 700) + "</g>").join("")}
 <rect x="347" y="311" width="781" height="301" rx="12" fill="white" stroke="#e1e2ed"/>
 ${label(370, 350, i === 1 ? "Project activity" : "Revenue over time", 19, "#242638", 700)}${rect(937, 338, 11, 11, 6, accent)}${label(956, 350, "This month", 12)}${rect(1035, 338, 11, 11, 6, "#c9cadd")}${label(1053, 350, "Last month", 12)}
 ${["$50K", "$40K", "$30K", "$20K", "$10K"].map((t, j) => label(367, 396 + j * 40, t, 12) + '<path d="M416 ' + (391 + j * 40) + 'H1100" stroke="#ececf3" stroke-dasharray="4 4"/>').join("")}
 <path d="M416 543Q485 490 552 507T681 478T812 470T965 453T1100 432" stroke="#c9cadd" stroke-width="3" stroke-dasharray="6 6" fill="none"/>
 <g transform="translate(34 90) scale(.975 .96)">
 ${i % 2 === 0 ? '<path d="' + line + 'V483H393Z" fill="url(#area)"/><path d="' + line + '" stroke="' + accent + '" stroke-width="4" fill="none"/>' : Array.from({ length: 24 }, (_, k) => rect(395 + k * 29, 480 - 70 - 80 * Math.sin(k * 4) ** 2, 20, 70 + 80 * Math.sin(k * 4) ** 2, 4, accent)).join("")}</g>
 ${[1, 5, 10, 15, 20, 25, 30].map((n, j) => label(410 + j * 109, 583, "Jun " + n, 12)).join("")}
 </svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
export const screens = [0, 1, 2, 3].map(screen);
