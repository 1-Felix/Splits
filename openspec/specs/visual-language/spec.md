# visual-language Specification

## Purpose

How every SPLITS page looks: the three themes and the one token contract they share, the type, and the colour ramps that carry meaning (intensity zones, the heatmap, status), so a colour on any page means the same thing on every other.

## Requirements

### Requirement: Three themes share one token contract
SPLITS SHALL offer three themes, `paper` (light, the default), `night` (dark)
and `bands` (light, with a coloured season band), defined in one registry.
Every theme SHALL define exactly the same tokens: surfaces, three text levels
(`ink`, `sub`, `faint`), rules, accent, status, `record`, the season band
(`band`, `bandInk`, `bandSub`), four series colours, the heatmap ramp, the
intensity ramp `z1`–`z5` and a map filter. Pages SHALL read colour only through
these tokens.

#### Scenario: A theme cannot lose a token
- **WHEN** the palette test inspects every theme
- **THEN** each defines exactly the contract's tokens, no more and no fewer

### Requirement: A retired theme name falls back to the default
A stored theme name the registry no longer knows SHALL fall back to the
default theme. The theme picker SHALL show each theme's ground and accent
together and name it.

#### Scenario: A retired theme name falls back
- **WHEN** a viewer's browser still stores the theme name `volt`
- **THEN** every page renders in `paper`, with no error

### Requirement: One intensity ramp means "how hard"
`z1`–`z5` SHALL be the only colours that encode intensity, reading darker, or
stronger, as intensity rises. Each theme's ramp SHALL pass the palette
validator's ordinal checks against that theme's panel. Contrast against the
surface SHALL rise from `z1` to `z5`, so `z5` is the strongest mark, and `z1`
SHALL stay at least 1.8:1 against the surface.

#### Scenario: The hardest step is never the palest
- **WHEN** a theme's `z5` has less contrast against its panel than its `z4`
- **THEN** the palette test fails

### Requirement: The intensity ramp keeps off the accent and the band
No step of `z1`–`z5` SHALL sit within 40° of hue of the accent. No step SHALL
be the season band's colour, or within 40° of hue of a chromatic band.

#### Scenario: A ramp on the brand blue is refused
- **WHEN** a theme's ramp passes through its band's blue
- **THEN** the palette test fails

### Requirement: Splits and reps wear their heart-rate zone
On the run page each split's and each rep's bar SHALL be coloured with the
ramp step of its heart rate, placed in the athlete's own zones: the watch's
bounds, else bands of max HR. Without a heart rate the bar SHALL be `faint`.

#### Scenario: A Z4 kilometre
- **WHEN** a split's average heart rate falls inside the athlete's zone 4
- **THEN** its bar is drawn in `z4`

### Requirement: The accent means now and you
The accent SHALL mark only the present and the viewer: today, the now cursor,
the current week, the athlete's current value, the active tab, focus and a
pressed control. It SHALL NOT mark a good result, a best value, a series, a zone,
a goal line, a logo or a link.

#### Scenario: A best value is ink, not accent
- **WHEN** a comparison summary marks the best value in a row
- **THEN** that value is the strongest ink on the row and the others are `sub`

### Requirement: Plan is an outline, done is a fill
A planned quantity SHALL be drawn as an outline and the done quantity as a
fill, on one scale. A missed plan SHALL be a dashed outline in `faint`, never red.
Doubt SHALL be drawn rather than coloured: a not-ready or estimated state uses a
dashed rule, suspect data a dotted one.

#### Scenario: Planned against done on the run page
- **WHEN** a run matched to a planned session is opened
- **THEN** the plan's distance or time is an ink outline and the run's is a fill
  in the run's heart-rate zone step, and no plan status is shown in red

### Requirement: Type carries hierarchy without capitals
Archivo SHALL be vendored as a variable font with its width (62.5–125%) and
weight (400–900) axes. Display numbers and state words SHALL run condensed
(`--display-stretch`). Numbers outside tables SHALL use Archivo with tabular,
lining figures; monospace SHALL appear only in table columns. Labels SHALL be
sentence case with no letter-spaced capitals.

#### Scenario: No eyebrow in capitals
- **WHEN** the run, archive, compare or course page renders
- **THEN** no label is set in letter-spaced capitals

### Requirement: Modules are separated by rules
A page module SHALL be a stretch of the page under a hairline rule, not a
rounded, shadowed tile. Only surfaces that float over the page (a popover, a
sheet, the compare tray) SHALL carry a shadow.

#### Scenario: A card is a rule
- **WHEN** any `.card` renders
- **THEN** it has a top rule, no side borders, no background and no corner radius

### Requirement: A course profile keeps its real relief
The course elevation profile SHALL have a minimum y-range of 100 m, widened
symmetrically about the course's midpoint, so a nearly flat course reads flat.

#### Scenario: A 19 m course reads flat
- **WHEN** a course with 19 m of relief is drawn
- **THEN** its profile spans at least 100 m and the relief fills at most a fifth
  of the plot height
