## ADDED Requirements

### Requirement: A policy can declare the points a series needs before it draws
A chart policy MAY declare `minPoints`. When no series carries that many readable points,
`buildSpec` SHALL return a collecting spec (`collecting: { have, need, unit }`, no layers, ticks,
legend or hover) and `renderChart` SHALL draw it as a labelled "Collecting data" mark instead of
a chart. A spec that draws SHALL carry `collecting: null`; a policy without `minPoints` SHALL never
collect.

#### Scenario: What counts as a readable point
- **WHEN** a series holds finite values, some of them weighted below the confidence floor
- **THEN** only the finite values at or above the floor count toward `minPoints`

#### Scenario: The collecting mark says how much exists
- **WHEN** a VO₂ max series (minPoints 4) has 3 monthly values and `pointUnit` "months"
- **THEN** the card shows "Collecting data" with three filled and one open dotted mark, no svg
- **AND** its accessible label reads "VO₂ max: collecting data, 3 of 4 months"

#### Scenario: The shipped thresholds
- **WHEN** the policies are read
- **THEN** VO₂ max and cadence declare `minPoints` 4, pace at reference HR and cadence at reference pace declare 3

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
