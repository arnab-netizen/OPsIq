import { ImageResponse } from "next/og";

export const alt = "FirstTry Evidence: audit evidence for Jira";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The product's own social card, generated at build time with Next's built-in renderer (no asset purchase). */
export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: 80, background: "#0f766e", color: "#ffffff" }}>
        <div style={{ fontSize: 40, opacity: 0.9, display: "flex" }}>FirstTry Evidence</div>
        <div style={{ fontSize: 84, fontWeight: 700, marginTop: 16, display: "flex" }}>Audit evidence made simple.</div>
        <div style={{ fontSize: 36, marginTop: 28, opacity: 0.9, display: "flex" }}>Audit evidence for Jira</div>
      </div>
    ),
    { ...size },
  );
}
