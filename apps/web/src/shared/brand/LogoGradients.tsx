/** Градиенты знака: полосы, G и C. */
export function LogoGradients({
  markId,
  gId,
  cId,
}: {
  markId: string;
  gId: string;
  cId: string;
}) {
  return (
    <>
      <linearGradient
        id={markId}
        gradientUnits="userSpaceOnUse"
        x1="30"
        y1="20"
        x2="180"
        y2="210"
      >
        <stop offset="0" stopColor="#3cc2ff" />
        <stop offset="0.5" stopColor="#3a6cff" />
        <stop offset="1" stopColor="#5b2fff" />
      </linearGradient>
      <linearGradient id={gId} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#3cc2ff" />
        <stop offset="1" stopColor="#3a6cff" />
      </linearGradient>
      <linearGradient id={cId} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#3f7aff" />
        <stop offset="1" stopColor="#5b2fff" />
      </linearGradient>
    </>
  );
}
