import { useState } from "react";
import { cn } from "@/lib/cn";

/** The fade under the light: eased, so no line shows where it ends. */
const FADE = "linear-gradient(to bottom, #000 0%, rgb(0 0 0 / 0.74) 30%, rgb(0 0 0 / 0.32) 58%, rgb(0 0 0 / 0.08) 82%, transparent 100%)";

/** A soft light at the top of a character's panel: a blurred copy of their
 * picture, else the colours of their hair and eyes. */
export function CharacterLight({ picture, colours }: { picture: string | null; colours: readonly string[] }) {
  const [a, b = a] = colours;
  return (
    <div className="absolute inset-x-0 top-0 h-80" style={{ maskImage: FADE, WebkitMaskImage: FADE }}>
      <div
        className={cn("absolute inset-0 transition-opacity duration-700", a && !picture ? "opacity-100" : "opacity-0")}
        style={a ? {
          background: `radial-gradient(70% 90% at 12% 0%, color-mix(in srgb, ${a} 30%, transparent), transparent 72%), radial-gradient(60% 80% at 92% -8%, color-mix(in srgb, ${b} 22%, transparent), transparent 72%)`,
        } : undefined}
      />
      {picture && <Blurred key={picture} src={picture} />}
      <div className="grain absolute inset-0 opacity-[0.05] mix-blend-overlay" />
    </div>
  );
}

function Blurred({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      src={src}
      alt=""
      onLoad={() => setLoaded(true)}
      className={cn("absolute inset-0 h-full w-full scale-125 object-cover object-top blur-3xl saturate-150 transition-opacity duration-700", loaded ? "opacity-40" : "opacity-0")}
    />
  );
}
