import { expect } from 'chai';
import {
  chooseFieldLayout,
  pairsWidth,
  rowWidth,
  type FieldWidth,
} from '../src/Properties/field-layout.js';

describe('details row field layout', () => {
  const gaps = { inner: 6, outer: 16, column: 10 };
  // Done, Due, Category, Tags, Repeat as a touch pointer draws them.
  const fields: FieldWidth[] = [
    { label: 38, control: 24 },
    { label: 26, control: 158 },
    { label: 66, control: 112 },
    { label: 34, control: 130 },
    { label: 50, control: 125 },
  ];

  it('measures one line as every pair, the inner gaps, and the gaps between items', () => {
    const pairs = 38 + 24 + 26 + 158 + 66 + 112 + 34 + 130 + 50 + 125;
    expect(rowWidth(fields, [], gaps)).to.equal(pairs + 5 * 6 + 4 * 16);
    // Hide, after the fields, is one more item.
    expect(rowWidth(fields, [34], gaps)).to.equal(pairs + 5 * 6 + 34 + 5 * 16);
  });

  it('sizes each column of two pairs to its widest label and control', () => {
    // Left pair: Done, Category, Repeat. Right pair: Due, Tags.
    expect(pairsWidth(fields, gaps)).to.equal(66 + 10 + 125 + 16 + 34 + 10 + 158);
  });

  it('keeps one line while it fits, then two pairs, then one', () => {
    const line = rowWidth(fields, [], gaps);
    const pairs = pairsWidth(fields, gaps);
    expect(chooseFieldLayout(fields, [], gaps, line)).to.equal('row');
    expect(chooseFieldLayout(fields, [], gaps, line - 1)).to.equal('pairs');
    expect(chooseFieldLayout(fields, [], gaps, pairs)).to.equal('pairs');
    expect(chooseFieldLayout(fields, [], gaps, pairs - 1)).to.equal('single');
  });

  it('counts what follows the fields toward one line only', () => {
    const line = rowWidth(fields, [], gaps);
    expect(chooseFieldLayout(fields, [34], gaps, line)).to.equal('pairs');
  });

  it('puts a lone field on its own row rather than in a pair', () => {
    expect(chooseFieldLayout([{ label: 38, control: 24 }], [], gaps, 10)).to.equal('single');
  });
});
