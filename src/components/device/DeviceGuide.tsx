import { useThemeStore } from "@/stores/themeStore";
import hidockP1Image from "@/assets/hidock-p1.png";

// Where each control sits on the device picture, as fractions of its width
// and height, with what the control does.
const CONTROLS: { x: number; y: number; name: string; detail: string }[] = [
  { x: 0.83, y: 0.21, name: "Noise cancellation", detail: "On while the red button is pushed down." },
  { x: 0.02, y: 0.3, name: "Power", detail: "On the left edge: turns the HiDock on and off." },
  { x: 0.5, y: 0.37, name: "Dial", detail: "Turn to adjust volume. Hold and speak to record a voice note." },
  { x: 0.3, y: 0.67, name: "Record and VoiceMark", detail: "Long-press until the light turns cyan to record. Short-press while recording to add a mark." },
  { x: 0.75, y: 0.73, name: "Mute", detail: "Mutes and unmutes your microphone." },
  { x: 0.3, y: 0.88, name: "Answer call", detail: "Answers an incoming call." },
  { x: 0.75, y: 0.93, name: "BlueCatch", detail: "Press once to connect your Bluetooth earphones. Press and hold to disconnect." },
];

const IMAGE_HEIGHT = 440;
const MARKER_SIZE = 20;

/** Labelled picture of the device's physical controls. */
export default function DeviceGuide() {
  const t = useThemeStore((s) => s.t);
  return (
    <div className="flex flex-1 items-start justify-center gap-10 overflow-y-auto px-8 py-6">
      <div className="relative shrink-0" style={{ height: IMAGE_HEIGHT }}>
        <img
          src={hidockP1Image}
          alt="HiDock P1 with its controls numbered"
          draggable={false}
          style={{ height: IMAGE_HEIGHT, width: "auto" }}
        />
        {CONTROLS.map((control, i) => (
          <span
            key={control.name}
            aria-hidden="true"
            className="absolute flex items-center justify-center rounded-full text-[11px] font-bold"
            style={{
              left: `calc(${control.x * 100}% - ${MARKER_SIZE / 2}px)`,
              top: `calc(${control.y * 100}% - ${MARKER_SIZE / 2}px)`,
              width: MARKER_SIZE,
              height: MARKER_SIZE,
              background: t.ac,
              color: t.acT,
              boxShadow: `0 0 0 2px ${t.cCt}`,
            }}
          >
            {i + 1}
          </span>
        ))}
      </div>

      <ol className="m-0 flex max-w-[360px] list-none flex-col gap-3 p-0 pt-2">
        {CONTROLS.map((control, i) => (
          <li key={control.name} className="flex gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 flex shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
              style={{ width: MARKER_SIZE, height: MARKER_SIZE, background: t.ac, color: t.acT }}
            >
              {i + 1}
            </span>
            <div>
              <div className="text-[13px] font-semibold">{control.name}</div>
              <div className="text-[12px]" style={{ color: t.tx2 }}>
                {control.detail}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
