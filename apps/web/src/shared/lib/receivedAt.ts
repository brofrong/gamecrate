// Когда значение пришло с сервера. Живой атом хранит последнее значение, даже когда его никто не
// рисует: компонент, смонтированный позже, без этой отметки счёл бы старое значение свежим.
const marks = new WeakMap<object, number>();

export const markReceived = (value: object, at = Date.now()): void => {
  marks.set(value, at);
};

/** Без отметки — момент первого обращения. */
export const receivedAt = (value: object): number => {
  const known = marks.get(value);
  if (known !== undefined) return known;
  const now = Date.now();
  marks.set(value, now);
  return now;
};
