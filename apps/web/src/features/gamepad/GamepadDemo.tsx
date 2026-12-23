// Экранный геймпад без игры — для лендинга: кнопки нажимаются, но никуда не ведут.
import { type CSSProperties, useState } from "react";
import { controls, defaultLayout } from "./layout";
import { PadControl } from "./PadControl";
import { createVirtualPad } from "./virtualPad";

/** Заполняет родителя; тот должен быть контейнером с `container-type: size`. */
export function GamepadDemo() {
  const [pad] = useState(createVirtualPad);
  return (
    <div
      aria-hidden="true"
      // `pan-y`: в игре кнопки держат палец себе, а здесь он должен прокручивать страницу.
      className="absolute inset-0 [&>*]:touch-pan-y!"
      style={{ "--u": "1cqh" } as CSSProperties}
    >
      {controls.map((spec, i) => (
        <PadControl
          key={spec.id}
          spec={spec}
          placement={defaultLayout.controls[spec.id]}
          zIndex={i + 1}
          opacity={82}
          pad={pad}
          onTouch={() => {}}
        />
      ))}
    </div>
  );
}
