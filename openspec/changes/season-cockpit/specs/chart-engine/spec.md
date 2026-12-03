## ADDED Requirements

### Requirement: A policy can declare the points a series needs before it draws
A chart policy MAY declare `minPoints`. When no series in a descriptor carries that many
readable points (finite values, and for weighted series only points at or above the confidence
floor), `buildSpec` SHALL return a collecting spec instead of a chart: no layers, ticks, legend or
hover points, `collecting: { have, need, unit }` (unit from the descriptor's `pointUnit`, default
"points"), and an accessible label "<series name>: collecting data, <have> of <need> <unit>". A
spec that draws SHALL carry `collecting: null`. `renderChart` SHALL render a collecting spec as a
labelled "Collecting data" mark with one filled mark per point it has and one open, dotted mark
per point still missing, and no svg. Policies without `minPoints` SHALL never collect.

The shipped policies declare `minPoints` 4 for VO₂ max and cadence, and 3 for pace at reference HR
and cadence at reference pace.

#### Scenario: Three flat months are not a trend
- **WHEN** a VO₂ max descriptor holds the values 43, 43, 43
- **THEN** the spec is collecting with have 3 and need 4, and the rendered element has no svg

#### Scenario: Thin evidence does not count
- **WHEN** a weighted series has four values of which two meet the confidence floor and the
  policy needs three
- **THEN** the spec is collecting with have 2

#### Scenario: Enough points draw the chart
- **WHEN** a descriptor reaches its policy's `minPoints`
- **THEN** the spec draws as before and carries `collecting: null`

### Requirement: A ribbon's fill can be stated by the chart
A descriptor MAY give `ribbonFill`, a CSS colour for the ribbon between two series; the ribbon
layer SHALL carry it as its `fill`, and without it the view's default fill applies.

#### Scenario: The trajectory gap is not drawn in the accent
- **WHEN** the progress trajectory passes `ribbonFill: "var(--line)"`
- **THEN** the ribbon layer's fill is `var(--line)`
