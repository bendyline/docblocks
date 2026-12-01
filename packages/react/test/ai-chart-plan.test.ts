/**
 * The planner's deterministic half: what a chart's facts say, how a model's
 * reply is read, and which of its titles and captions are kept. The model
 * picks and words; these checks decide what reaches the document.
 */

import { expect } from 'chai';
import { enumerateCharts } from '../src/Ai/chart-candidates.js';
import {
  chartFacts,
  fractionPhrase,
  proseValue,
  roundForProse,
  timesPhrase,
} from '../src/Ai/chart-facts.js';
import {
  acceptPick,
  buildChartPlanRequest,
  chartMenu,
  checkClaims,
  checkWording,
  isLabelTitle,
  parseChartPlan,
  writtenNumbers,
} from '../src/Ai/chart-plan.js';
import { profileTable } from '../src/Ai/chart-profile.js';
import type { TableDataSource } from '../src/Ai/chart-sources.js';

const SALES = {
  headers: ['Region', 'Revenue ($K)', 'Orders'],
  rows: [
    ['North', '4,210', '1,380'],
    ['South', '2,940', '1,020'],
    ['East', '1,530', '610'],
    ['Online', '5,120', '2,410'],
  ],
};

function menuOf(table: { headers: string[]; rows: string[][] }) {
  return chartMenu(enumerateCharts(profileTable(table.headers, table.rows)), table, 8);
}

describe('chart facts', () => {
  it('writes values as prose does, exact and with the unit in place', () => {
    expect(proseValue(63_400, '')).to.equal('63,400');
    expect(proseValue(4_210, '$K')).to.equal('$4.21M');
    expect(proseValue(12.5, '%')).to.equal('12.5%');
    expect(proseValue(22.834, '°C')).to.equal('22.8 °C');
    expect(proseValue(-120, '$K')).to.equal('-$120,000');
    expect(proseValue(1_429_000, '')).to.equal('1.43M');
    expect(roundForProse(180.31)).to.equal(180);
    expect(roundForProse(4.087)).to.equal(4.09);
  });

  it('says ratios and shares without false precision', () => {
    expect(timesPhrase(1.52)).to.equal('52% more than');
    expect(timesPhrase(2.18)).to.equal('more than twice');
    expect(timesPhrase(3.02)).to.equal('three times');
    expect(timesPhrase(3.36)).to.equal('more than three times');
    expect(timesPhrase(24.7)).to.equal('more than 24 times');
    expect(timesPhrase(24.95)).to.equal('nearly 25 times');
    expect(fractionPhrase(64.2, 'visits')).to.equal('nearly two-thirds of visits');
    expect(fractionPhrase(54, 'revenue')).to.equal('more than half of revenue');
    expect(fractionPhrase(87, 'events')).to.equal('nearly nine in ten events');
    expect(fractionPhrase(41, 'visits')).to.equal(null);
  });

  it('computes the leader, its share and the gap from the plotted rows', () => {
    const revenue = menuOf(SALES).find(
      (item) => item.candidate.signature === 'category:Region>Revenue ($K)',
    )!;
    expect(revenue.facts.facts[0]).to.equal('highest Online $5.12M');
    expect(revenue.facts.facts.join('; ')).to.include('Online is 37% of the total $13.8M');
    expect(revenue.facts.title).to.equal('Online leads on revenue');
  });

  it('keeps a table’s own Other row and says nothing of first-to-last for a cycle', () => {
    const shares = {
      headers: ['Browser', 'Share (%)'],
      rows: [
        ['Chrome', '64.2'],
        ['Safari', '19.1'],
        ['Edge', '5.3'],
        ['Other', '11.4'],
      ],
    };
    const share = menuOf(shares).find((item) => item.candidate.recipe.family === 'share')!;
    // The table's Other row is data: it outranks Edge, so Edge is lowest.
    expect(share.facts.facts).to.include('lowest Edge 5.3%');
    expect(share.facts.facts).to.include('next Safari 19.1%');

    const months = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const rain = [5.6, 3.5, 3.7, 2.7, 1.9, 1.5, 0.6, 0.9, 1.5, 3.5, 5.9, 5.5];
    const climate = {
      headers: ['Month', 'Rainfall (in)'],
      rows: months.map((month, index) => [month, String(rain[index])]),
    };
    const trend = menuOf(climate)[0]!;
    expect(trend.facts.facts).to.deep.equal(['highest Nov 5.9 in', 'lowest Jul 0.6 in']);
    expect(trend.facts.title).to.equal('Rainfall peaks in Nov, at 5.9 in');
  });

  it('gives no percent change from a loss or on a scale with no true zero', () => {
    const months = ['Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026', 'May 2026', 'Jun 2026'];
    const profit = menuOf({
      headers: ['Month', 'Profit ($K)'],
      rows: months.map((month, index) => [month, String([-120, -80, -30, 10, 45, 94][index])]),
    })[0]!;
    expect(profit.facts.title).to.equal('Profit turned positive in Apr 2026');
    expect(profit.facts.caption).to.not.match(/\d%/u);
    expect(profit.facts.percents).to.deep.equal([]);

    const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05'];
    const heat = menuOf({
      headers: ['Day', 'Temperature (°C)'],
      rows: days.map((day, index) => [day, String([22.84, 23.4, 24.1, 24.9, 25.71][index])]),
    }).find((item) => item.candidate.recipe.family === 'trend')!;
    // 22.8 to 25.7 as shown, not 2.87 from the stored values; no "rose 13%".
    expect(heat.facts.title).to.equal('Temperature rose 2.9 °C from Jun 1 to Jun 5');
    expect(heat.facts.caption).to.include('on Jun 1');
    expect(heat.facts.caption).to.include('rising every day');
    expect(heat.facts.percents).to.deep.equal([]);
  });

  it('says how many answers gave a top-two score, and words averages as highest', () => {
    const answers = [
      ...Array.from({ length: 30 }, () => ['5', 'Billing', '4']),
      ...Array.from({ length: 50 }, () => ['4', 'Returns', '9']),
      ...Array.from({ length: 12 }, () => ['3', 'Billing', '12']),
      ...Array.from({ length: 6 }, () => ['2', 'Returns', '20']),
      ...Array.from({ length: 2 }, () => ['1', 'Shipping', '31']),
    ];
    const menu = chartMenu(
      enumerateCharts(profileTable(['Satisfaction (1–5)', 'Team', 'Wait (minutes)'], answers)),
      { headers: ['Satisfaction (1–5)', 'Team', 'Wait (minutes)'], rows: answers },
      12,
    );
    const scores = menu.find(
      (item) => item.candidate.signature === 'category:Satisfaction (1–5)>Count:count',
    )!;
    expect(scores.facts.title).to.equal('80% of rows gave satisfaction a 4 or 5');
    const wait = menu.find(
      (item) => item.candidate.signature === 'category:Team>Wait (minutes):mean',
    )!;
    // A wide lead is told against the runner-up, in words.
    expect(wait.facts.title).to.equal('Shipping has three times the average wait of Returns');
  });

  it('returns null when the plotted rows leave fewer than three points', () => {
    const candidate = enumerateCharts(profileTable(SALES.headers, SALES.rows))[0]!;
    const facts = chartFacts(
      { ...candidate, recipe: { ...candidate.recipe, filter: 'Region=North' } },
      SALES,
    );
    expect(facts).to.equal(null);
  });
});

describe('reading a plan', () => {
  const menu = menuOf(SALES);

  it('keeps known ids once each, up to the number asked for', () => {
    const picks = parseChartPlan(
      '```json\n{"charts":[{"id":"C2","title":"a","caption":"b"},{"id":"c2"},{"id":"C9"},{"id":"1"},{"id":"C3"}]}\n```',
      menu,
      2,
    );
    expect(picks?.map((pick) => pick.id)).to.deep.equal(['C2', 'C1']);
  });

  it('accepts a bare array and returns null for prose', () => {
    expect(parseChartPlan('[{"id":"C1","title":"t","caption":"c"}]', menu, 2)).to.have.length(1);
    expect(parseChartPlan('I would pick the first chart.', menu, 2)).to.equal(null);
  });

  it('asks for the menu ids in its schema', () => {
    const source: TableDataSource = {
      kind: 'table',
      id: 'table:q3',
      sectionId: 'q3',
      heading: 'Q3',
      pinned: false,
      context: 'Online overtook North.',
      position: 1,
      headers: SALES.headers,
      rows: SALES.rows,
    };
    const request = buildChartPlanRequest({
      documentTitle: 'Sales',
      source,
      table: SALES,
      menu,
      picks: 2,
    });
    const schema = request.responseFormat?.schema as {
      properties: {
        charts: { maxItems: number; items: { properties: { id: { enum: string[] } } } };
      };
    };
    expect(schema.properties.charts.maxItems).to.equal(2);
    expect(schema.properties.charts.items.properties.id.enum).to.deep.equal(
      menu.map((item) => item.id),
    );
    expect(request.purpose).to.equal('illustrate');
    expect(request.messages[1]!.content).to.include('Online overtook North.');
  });
});

describe('checking wording', () => {
  const revenue = menuOf(SALES).find(
    (item) => item.candidate.signature === 'category:Region>Revenue ($K)',
  )!;

  it('reads how precisely each number is written', () => {
    expect(writtenNumbers('Online had $5.1M, 37% of it, and 2,410 orders')).to.deep.equal([
      { value: 5_100_000, step: 100_000, percent: false },
      { value: 37, step: 1, percent: true },
      { value: 2410, step: 1, percent: false },
    ]);
  });

  it('allows the facts’ numbers to the precision written, and nothing else', () => {
    expect(checkWording('Online brought in $5.1M, 37% of all revenue.', revenue.facts)).to.equal(
      true,
    );
    expect(checkWording('Online brought in $5,120,000.', revenue.facts)).to.equal(true);
    expect(checkWording('Online brought in $5.4M.', revenue.facts)).to.equal(false);
    expect(checkWording('Online brought in 40% of revenue.', revenue.facts)).to.equal(false);
  });

  it('does not let a ratio pass as a percentage', () => {
    // Online is 3.3× East; "3.3%" would be a different claim.
    expect(checkWording('Online is 3.3 times East.', revenue.facts)).to.equal(true);
    expect(checkWording('Online is 3.3% of the total.', revenue.facts)).to.equal(false);
  });

  it('replaces label titles and failed wording with the templates', () => {
    expect(isLabelTitle('Revenue by Region (largest first)')).to.equal(true);
    expect(isLabelTitle('Revenue by region – bar chart')).to.equal(true);
    expect(isLabelTitle('Online overtook North in Q3')).to.equal(false);
    // Verbless axis names, as small models write them.
    for (const label of [
      'Revenue by Region',
      'Average humidity trend',
      'Life expectancy vs GDP',
      'Latency Trend Over Time',
      'Team size distribution',
      'Engineering vs People Ops ratio',
    ]) {
      expect(isLabelTitle(label), label).to.equal(true);
    }
    for (const headline of [
      'Chrome dominates browser share',
      'Revenue peaks in December',
      'Shipments climbed every month of the quarter',
      'West sells the most by far',
    ]) {
      expect(isLabelTitle(headline), headline).to.equal(false);
    }
    const kept = acceptPick(
      { id: revenue.id, title: 'Online is now our biggest region', caption: 'Online made $5.12M.' },
      revenue,
    );
    expect(kept.titleFromModel && kept.captionFromModel).to.equal(true);
    const replaced = acceptPick(
      { id: revenue.id, title: 'Revenue ($K) by Region', caption: 'Online made $6M.' },
      revenue,
    );
    expect(replaced.title).to.equal(revenue.facts.title);
    expect(replaced.caption).to.equal(revenue.facts.caption);
  });
});

describe('checking claims words make', () => {
  const rising = { ratios: [1.74, 1 / 1.74], steady: null, correlation: null } as const;

  it('holds a multiple to the ratios the facts give', () => {
    // $3.8M to $6.6M is +74%: not "more than doubled".
    expect(checkClaims('Revenue More Than Doubled Over Two Years', rising)).to.equal(false);
    expect(checkClaims('Revenue nearly doubled over two years', rising)).to.equal(true);
    const tripled = { ratios: [3.08], steady: null, correlation: null } as const;
    expect(checkClaims('Units more than doubled by December', tripled)).to.equal(true);
    expect(checkClaims('Units tripled from January to December', tripled)).to.equal(true);
  });

  it('allows "every quarter" only when the series moved every period', () => {
    expect(checkClaims('Headcount grew by 26 people each quarter', rising)).to.equal(false);
    expect(checkClaims('Shipments rose every month', { ...rising, steady: 'rise' })).to.equal(true);
  });

  it('rejects a step the facts never give', () => {
    expect(checkClaims('a 161% rise over the previous month', rising)).to.equal(false);
    expect(checkClaims('up 12% month-over-month', rising)).to.equal(false);
  });

  it('holds a correlation to its sign', () => {
    const negative = { ratios: [], steady: null, correlation: -0.93 } as const;
    expect(checkClaims('High humidity is associated with high temperatures', negative)).to.equal(
      false,
    );
    expect(checkClaims('A positive link between heat and humidity', negative)).to.equal(false);
    expect(checkClaims('Humidity drops as temperature rises', negative)).to.equal(true);
    const positive = { ratios: [], steady: null, correlation: 0.72 } as const;
    expect(checkClaims('Higher GDP per capita goes with longer lives', positive)).to.equal(true);
    expect(checkClaims('Richer countries tend to live longer', positive)).to.equal(true);
  });
});
