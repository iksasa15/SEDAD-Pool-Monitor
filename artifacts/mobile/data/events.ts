export type EventKind = 'Real' | 'False alarm';
export type EventStatus = 'Resolved' | 'False alarm' | 'On the way';

export type PoolEvent = {
  id: number;
  type: string;
  date: string;
  kind: EventKind;
  status: EventStatus;
  who: string;
  score: number;
};

export const initialEvents: PoolEvent[] = [
  {
    id: 1,
    type: 'Possible drowning',
    date: 'Today · 10:42 AM',
    kind: 'Real',
    status: 'Resolved',
    who: 'Sara',
    score: 89,
  },
  {
    id: 2,
    type: 'Unusual movement',
    date: 'Yesterday · 4:18 PM',
    kind: 'False alarm',
    status: 'False alarm',
    who: 'Omar',
    score: 58,
  },
  {
    id: 3,
    type: 'Possible drowning',
    date: 'Oct 7 · 5:06 PM',
    kind: 'False alarm',
    status: 'False alarm',
    who: 'Sara',
    score: 91,
  },
  {
    id: 4,
    type: 'Unusual movement',
    date: 'Oct 6 · 11:24 AM',
    kind: 'Real',
    status: 'Resolved',
    who: 'Omar',
    score: 62,
  },
  {
    id: 5,
    type: 'Unusual movement',
    date: 'Oct 5 · 3:16 PM',
    kind: 'Real',
    status: 'Resolved',
    who: 'Omar',
    score: 55,
  },
  {
    id: 6,
    type: 'Possible drowning',
    date: 'Oct 4 · 12:08 PM',
    kind: 'False alarm',
    status: 'False alarm',
    who: 'Sara',
    score: 87,
  },
];
