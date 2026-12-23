const icons = {
  settings: 'M10 3h4l.6 2.6 1.8 1.1 2.6-.8 2 3.4-2 1.8v2l2 1.7-2 3.4-2.6-.8-1.8 1L14 21h-4l-.6-2.6-1.8-1-2.6.8-2-3.4 2-1.7v-2L3 9.3l2-3.4 2.6.8 1.8-1.1zM15.2 12a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 1 1 6.4 0',
  users: 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2m10-14.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 3a3.6 3.6 0 0 1 0 7m1 4a5 5 0 0 1 5 5v2',
  automation:'M13.5 2 4 14h7l-.5 8L20 10h-7z',
  check:'m5 12 4 4L19 6',
  plus: 'M12 5v14M5 12h14',
  scan: 'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M4 12h16M8 8h8M8 16h5',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M2 12h20M12 2C6 7 6 17 12 22C18 17 18 7 12 2',
  panel: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M9 4v16',
  sparkle: 'M10 4c1 6 3 8 8 9-5 1-7 3-8 9-1-6-3-8-8-9 5-1 7-3 8-9M19 2v6m-3-3h6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  minus: 'M5 12h14',
  key: 'M15 14a6 6 0 1 0-5-5L3 16v5h5v-3h3v-3zM16 8h.01',

  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2',
  phone: 'M6 2h12v20H6zM11 19h2',
  monitor: 'M2 4h20v13H2zM12 17v4M7 21h10',
  file: 'M14 2H4v20h16V8zM14 2v6h6M8 13h8M8 17h6',
  refresh: 'M20 11a8 8 0 0 0-14-5L3 9m0-6v6h6m-5 4a8 8 0 0 0 14 5l3-3m0 6v-6h-6',
  left: 'm15 6-6 6 6 6', right: 'm9 6 6 6-6 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5',
  close: 'M6 6l12 12M6 18 18 6',
  data: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0M4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  folder: 'M3 5h7l2 2h9v12H3zM3 10h18',
  arrow: 'M6 18 18 6M7 6h11v11',
  chart: 'M4 4v16h16M8 15l4-5 3 2 5-7',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  shop: 'M4 10v10h16V10M5 4h14l2 6q-3 4-6 0-3 4-6 0-3 4-6 0zM10 20v-5h4v5',
  music: 'M14 15.5a4.5 4.5 0 1 1-4.5-4.5M14 15.5V3q1 5 6 5',
  bag: 'M5 7h14l1.5 13h-17L5 7zm4 1V6a3 3 0 0 1 6 0v2m-6 5q3 4 6 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
}
export function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>
}
