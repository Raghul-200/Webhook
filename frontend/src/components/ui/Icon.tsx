const paths = {
  menu: "M3 5h18M3 12h18M3 19h18",
  shield:
    "M12 2 3.5 5.5V11c0 5 3.5 8.5 8.5 11 5-2.5 8.5-6 8.5-11V5.5ZM8 12l3 3 5-6",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2",
  building:
    "M3 21h18M5 21V4q0-1 1-1h9q1 0 1 1v17M16 9h3q1 0 1 1v11M9 21v-4h3v4M9 7h.4M12 7h.4M9 10h.4M12 10h.4M9 13h.4M12 13h.4",
  globe:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22 18 17 18 7 12 2Z",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.8M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.8-1.8",
  plus: "M5 12h14M12 5v14",
  arrow: "M3 12h17m-7-7 7 7-7 7",
  check: "m4 12 5 5L20 6",
  close: "M6 6l12 12M6 18 18 6",
  key: "M14 14a6 6 0 1 0-4-4l-8 8v4h4v-3h3v-3h3ZM16.5 7.5h.01",
  copy: "M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2ZM16 5V4q0-2-2-2H5Q3 2 3 4v11q0 2 1 2",
  folder: "M3 7V6q0-2 2-2h5l2.5 3H20q1.5 0 1.5 2v9q0 2-2 2H5q-2 0-2-2ZM3 10h18",
  down: "m6 9 6 6 6-6",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  logout: "M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5",
};

export default function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
