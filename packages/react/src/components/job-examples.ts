import type { NewDocumentTemplate } from '../DocBlocksShell/new-document-templates.js';

// Complete, editable examples. They never require a model, a task folder or an account.
export const examples: NewDocumentTemplate[] = [
  {
    id: 'plan',
    label: 'Plan a job',
    description: 'A customer order with next steps',
    name: 'Garden Club flower order',
    body: `## Order

12 small arrangements in white and green for the Garden Club lunch. Pickup is Wednesday at 10 am.

## Before Monday

- [ ] Confirm vase colors with Maya.
- [ ] Check the stock list and agree on a price.

## Wednesday morning

- [ ] Pack the arrangements in two trays.
- [ ] Have the order ready at the front counter by 10 am.
`,
    spreadsheet: false,
    example: true,
  },
  {
    // Bare underscores are thematic breaks. Keep answer lines and numbering
    // as text so they survive conversion to and from both Office formats.
    id: 'lesson',
    label: 'Make a handout',
    description: 'A science activity to print or present',
    name: 'Where did the water go',
    body: `Name __________  Date ________

## A disappearing puddle

After a rainstorm, a puddle formed on the playground. By lunchtime the sun was out and the puddle was gone.

Question 1. Where do you think the water went?

Answer __________________________________________

Question 2. What might change if the puddle were in the shade?

Answer __________________________________________

## Draw your idea

Draw the puddle in the morning and at lunchtime. Use an arrow to show where the water moved.
`,
    spreadsheet: false,
    example: true,
  },
  {
    id: 'meeting-notes',
    label: 'Organize errands',
    description: 'A checklist grouped by stop',
    name: 'Saturday errands',
    body: `## Before leaving

- [ ] Gather the library books and tote bags.
- [ ] Measure the empty picture frame.

## Library

- [ ] Return the books before noon.
- [ ] Pick up the reserved cookbook.

## Market

- [ ] Buy bread, apples, and coffee.
- [ ] Look for a print that fits the frame.
`,
    spreadsheet: false,
    example: true,
  },
];
