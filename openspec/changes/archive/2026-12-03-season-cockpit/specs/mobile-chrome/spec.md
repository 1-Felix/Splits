## MODIFIED Requirements

### Requirement: Long-form and secondary content opens in a sheet
Long-form detail (the coach note, the coach log, a chart's evidence panel, settings) SHALL open in a shared sheet rather than expanding the document: a bottom sheet below the phone breakpoint, a centred dialog on a desk. The sheet SHALL be dismissible by Escape, by tapping outside it, and by dragging it down on a phone; it SHALL trap focus; a scroll inside it SHALL NOT chain to the page. Content routed to a sheet SHALL remain fully present.

#### Scenario: Nothing is lost to the sheet
- **WHEN** a viewer opens the coach note, the coach log or a chart's evidence panel
- **THEN** the full content is present inside the sheet, reachable in one activation from where it was summarised

#### Scenario: A desk gets a dialog, not a bottom sheet
- **WHEN** the coach log opens on a screen wider than the tablet tier
- **THEN** it is a centred dialog with no drag handle

#### Scenario: The sheet does not leak scroll
- **WHEN** the viewer flings past the end of a sheet's scrollable content
- **THEN** the page behind the sheet does not scroll
