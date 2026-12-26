const PATHS = {
  menu: 'M3 5h14M3 10h14M3 15h9',
  plus: 'M10 4v12M4 10h12',
  close: 'm5.5 5.5 9 9m0-9-9 9',
  send: 'M10 16V4.5M5 9.5l5-5 5 5',
  stop: 'M6 6h8v8H6z',
  check: 'm4.5 10.5 3.5 3.5 7.5-8',
  dash: 'M5 10h10',
  next: 'm8 5.5 4.5 4.5L8 14.5',
};

export const Icon = ({ name }) => <svg className="icon" viewBox="0 0 20 20" aria-hidden="true"><path d={PATHS[name]} /></svg>;
