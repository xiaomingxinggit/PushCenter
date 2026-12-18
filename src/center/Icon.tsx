const icons = {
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
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
}
export function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>
}
