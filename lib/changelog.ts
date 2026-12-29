// "What's New" entries, newest FIRST.
//
// This ships with the deploy, so adding an entry here is what makes the popup
// appear — there's no separate CMS or database to keep in sync. Bump `version`
// whenever you want the card to resurface; users who already dismissed the
// current version won't see it again until it changes.
//
// Only the newest WHATS_NEW_LIMIT entries are ever shown; older ones age out.

export const CHANGELOG_VERSION = '2026.12.29-rest-and-w1';
export const WHATS_NEW_LIMIT = 5;

export type ChangelogEntry = {
  date: string;      // YYYY-MM-DD
  title: string;
  body: string;
  tag?: 'new' | 'fix' | 'improved';
};

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: '2026-12-29',
    title: 'Post-deload Week 1 quiet summary & exact Android rest alarms',
    body: 'Post-deload Week 1 (CNS Intro) sessions no longer flag planned ~95% re-entry loads as declines or trigger Tough Session warnings. On the Android APK, rest-timer notifications now use USE_EXACT_ALARM plus deduplicated in-service timers to fire on the exact second when backgrounded or screen-off, and stay silent while the app is open in the foreground.',
    tag: 'fix',
  },
  {
    date: '2026-12-28',
    title: 'Interactive GPS maps, running PRs & social ad-hoc sharing',
    body: 'Added real interactive Leaflet GPS maps (Street, Dark, Topo & offline SVG) with clickable mile/half-mile markers and a Pace & Elevation profile, Strava-style Best Efforts PRs (400m to Half Marathon), negative split detection, 4-week running pace & Zone 2 progressive overload charts, unified Lifting + Cardio Routines under /routines, "Want to share with followers?" prompts for ad-hoc lifts and non-routine runs with per-follower opt-in Ad-hoc Lifts / Ad-hoc Runs notification toggles, readable Calendar "Run" chips, Recent Sessions runs on Dashboard, heart-ECG icon, and full running stats in Year in Review.',
    tag: 'new',
  },
  {
    date: '2026-12-28',
    title: 'Android APK shell, native banners & offline rest alarms',
    body: 'Added the Capacitor Android APK wrapper with native Kotlin foreground services for screen-off pocket GPS, live lock-screen running & lifting/rest banners, exact offline rest-timer alarms with music audio ducking, and automated GitHub Releases APK builds (while keeping web/iOS untouched).',
    tag: 'new',
  },
  {
    date: '2026-12-28',
    title: '3-2-1-Run countdown, goal cues, VDOT & cardio routines',
    body: 'Added headphone 3-2-1-Run start countdown and Strava-style mile & goal-crossing voice cues ("1 mile in 9 minutes 20 seconds", ahead/behind goal pace, "Goal reached!"), plus Running Goals, Daniels-Gilbert VDOT & Riegel calculator, starter Cardio Routines with Calendar scheduling, compensated TDEE (0.72×14d net avg), and leg-day interference alerts.',
    tag: 'new',
  },
  {
    date: '2026-12-28',
    title: 'Live In-App Run Tracker & encrypted routes',
    body: 'Track runs privately right inside /cardio/live with warm-up/working/cool-down/split-leg controls, live GPS trail, rolling pace, voice mile callouts, AMOLED Pocket Mode, crash recovery, Hide-Home 200m route trimming, and optional client-side AES-256-GCM zero-knowledge route encryption.',
    tag: 'new',
  },
  {
    date: '2026-12-28',
    title: 'Cardio Hub, GPX import/export, mile splits & GAP',
    body: 'Added the new Cardio Hub (/cardio) with .gpx import/export, multi-segment split runs (excluding warm-ups/cool-downs from working pace), moving vs. elapsed time, Minetti Grade-Adjusted Pace (GAP), SVG route & elevation maps, Frandsen 30-day safe long-run cap, 80/20 intensity audit, and 14-day compensated TDEE allowance.',
    tag: 'new',
  },
  {
    date: '2026-12-23',
    title: 'Quiet deload sessions & clean post-deload history',
    body: 'Deload sessions no longer trigger rep-range warnings, floor alerts, rest-dropoff toasts, or short-rest summary notes — and deload weights are excluded from history comparisons so next week always references your real working numbers.',
    tag: 'fix',
  },
  {
    date: '2026-12-23',
    title: 'Post-deload Week 1 (CNS Intro) & Week 2 (PR Window)',
    body: 'After a completed deload, Week 1 eases back into ~95% of your pre-deload load at 2–3 RIR to re-groove CNS coordination, followed by a Week 2 PR window suggesting a working-set load or rep PR when readiness peaks.',
    tag: 'new',
  },
  {
    date: '2026-12-22',
    title: 'Evidence-based deload prescriptions (weight, reps, RIR & sets)',
    body: "Marking a workout as a Deload now suggests ~85% of your effective working load, ~80% of your last session's reps, 4–5 RIR, and ~50% of your working sets (with proper effective-load conversion for assisted and bodyweight lifts) so you clear fatigue without losing strength.",
    tag: 'improved',
  },
  {
    date: '2026-12-14',
    title: 'Pull-up & assisted pull-up grip variations',
    body: 'Added Wide Grip, Neutral Grip, and Close Grip variations for both bodyweight and assisted pull-ups (plus Assisted Chin-Up Machine) with tailored secondary muscle mappings, and fixed assisted/bodyweight load metadata when logging supersets, drop sets, or myo-reps.',
    tag: 'new',
  },
  {
    date: '2026-12-09',
    title: 'Ad-hoc workouts on the Training Calendar',
    body: 'Completed ad-hoc and unscheduled workouts now appear directly on your calendar (highlighted green with a chip) and can be opened from the day panel — and they are included in your Year in Review (Wrapped).',
    tag: 'new',
  },
  {
    date: '2026-12-09',
    title: 'Smarter weight prefill when reordering exercises',
    body: 'Position-aware history no longer reaches back months to grab stale weights when you routinely reorder an exercise, and dragging/moving an unstarted exercise now refreshes its reference weight for the new slot. Assisted exercises also say "ready to reduce assistance" when you hit the top of your rep range.',
    tag: 'fix',
  },
  {
    date: '2026-12-09',
    title: 'Refined exercise muscle mappings',
    body: 'Updated 45° Back Extension to credit hamstrings, glutes, and hip extensors alongside lower back, and cleaned up secondary muscle mappings on leg curls and squats/split squats.',
    tag: 'improved',
  },
  {
    date: '2026-11-14',
    title: 'Dual Pulley Lat Pulldown variations',
    body: 'Added separate Dual Pulley Lat Pulldown exercises (Wide Grip, Close Grip, and Dual Handles) configured as unilateral with single-stack pin weight so their felt load and progression stay separate from single-pulley lat pulldowns.',
    tag: 'new',
  },
  {
    date: '2026-10-15',
    title: 'Persistent workout & rest timers',
    body: 'Workout elapsed time now stays accurate across navigation, and active rest countdowns persist seamlessly if you step out to the dashboard and back — complete with live rest timers right on your in-progress cards.',
    tag: 'improved',
  },
  {
    date: '2026-10-15',
    title: 'Smarter set-to-set fatigue coaching',
    body: 'Increasing weight on subsequent sets naturally results in fewer reps. The coach now evaluates effective load retention and target rep ranges, eliminating false fatigue warnings when you increase weight.',
    tag: 'improved',
  },
  {
    date: '2026-10-08',
    title: 'Routine auto-updates on consistent swaps',
    body: 'If you swap an exercise for the same alternative two sessions in a row, the app now notices and offers to permanently update your routine with the new exercise.',
    tag: 'new',
  },
  {
    date: '2026-10-08',
    title: 'Mesocycle tracking',
    body: 'You can now explicitly restart your 6-week mesocycle from the dashboard, keeping your progression blocks organized.',
    tag: 'new',
  },
  {
    date: '2026-10-08',
    title: 'Full control when swapping exercises',
    body: 'When you swap an exercise mid-workout, you now get the full setup panel — customize sets, reps, RIR, and rest timers exactly how you want them.',
    tag: 'improved',
  },
  {
    date: '2026-10-08',
    title: 'Clearer history context',
    body: 'The app now clearly tells you if it\'s comparing your current set to a past session where you did the exercise "fresh" (at the start of a workout) rather than fatigued.',
    tag: 'improved',
  },
  {
    date: '2026-09-24',
    title: 'Declines compared to your last session, not your best one',
    body: "Progress was being measured against your best set in recent history, so anything short of a near-PR looked like a decline — identical dip sessions a week apart were reported as -11%. It now compares against your previous session at a comparable point in the workout.",
    tag: 'fix',
  },
  {
    date: '2026-09-24',
    title: 'Quieter between-set feedback',
    body: 'Reps dipping while you stay in range no longer prompts anything. Growth is similar from about 5 to 30 reps when sets are near failure, so falling out of the range is not a problem — you will only hear about it below 5 reps, or when the drop is steeper than typical for that set number.',
    tag: 'improved',
  },
  {
    date: '2026-09-24',
    title: 'Progress graph surfaces what you actually train',
    body: 'The graph now opens on one of your recently trained lifts, rotating between them, and the picker groups Recently trained and Most performed above the full list — based on sets you completed, not what was planned.',
    tag: 'new',
  },
  {
    date: '2026-08-28',
    title: 'Compares like with like',
    body: "An exercise done last, on already-fatigued muscles, is now compared against the last time it ran in that slot — not against a day you did it fresh. Less weight at the end of a session isn't a decline, and it's no longer treated as one.",
    tag: 'new',
  },
  {
    date: '2026-08-28',
    title: 'One bad day is no longer a deload signal',
    body: 'A decline now has to clear normal day-to-day variation and repeat across two sessions before the app suggests deloading. Holding steady is reported as a plateau, which is normal and not a warning.',
    tag: 'fix',
  },
  {
    date: '2026-08-28',
    title: 'Drop sets counted honestly',
    body: 'Drop-set and myo-rep fragments still count as volume, but no longer set estimated 1RMs — a fatigued set understates what you can actually lift. This also removes a phantom PR that appeared on every drop-set session.',
    tag: 'fix',
  },
  {
    date: '2026-08-28',
    title: 'Rest reminder between sets',
    body: "If reps fall unusually steeply AND you cut the rest short, a brief note now appears suggesting a longer rest — because short rest, not the weight, is often the cause.",
    tag: 'new',
  },
  {
    date: '2026-08-27',
    title: 'Assisted machines chart correctly',
    body: 'Progress graphs treated a lower pin on an assisted machine as a lighter set, when it actually means less help and a harder rep — so getting stronger plotted as a decline. They now chart the load you truly worked against.',
    tag: 'fix',
  },
  {
    date: '2026-08-27',
    title: 'Backing off mid-workout is no longer read as regression',
    body: "Going heavy on set 1, missing the range, then dropping weight to hit it is autoregulation — your top-end load never moved. The app now records your heaviest set as the day's best instead of the lighter back-off set, and only warns about a load drop if your actual top-end load fell.",
    tag: 'fix',
  },
  {
    date: '2026-08-27',
    title: 'Reps falling across sets is normal',
    body: 'Losing reps set to set is fatigue, not proof the weight was too heavy — pooled data has set 3 around 55% of set 1. The app now judges the load from set 1, the only one you take fresh, and says so instead of leaving you guessing.',
    tag: 'new',
  },
  {
    date: '2026-08-26',
    title: 'Added exercises remember your history',
    body: 'An exercise you add mid-workout now loads its own past sessions, so the weight prefills and the "last time" reference shows up instead of starting blank.',
    tag: 'fix',
  },
  {
    date: '2026-08-26',
    title: 'Progression notices when the weight went down',
    body: "If your load dropped last session, you'll be told to work back to it rather than to add weight on top of it. The reference numbers now stay visible when an exercise moves position too.",
    tag: 'fix',
  },
  {
    date: '2026-08-26',
    title: 'Private ideas and voting',
    body: 'Suggestions can be public or private. Public ones can be voted up or down, and the most-wanted open ideas rise to the top.',
    tag: 'new',
  },
  {
    date: '2026-08-25',
    title: 'Deloads and comebacks are understood',
    body: "Mark a session as a deload, and the app stops reading the lighter weights as failure. After a real break it offers a scaled starting load instead — and it measures breaks from sets you actually logged, so moving days around your week never counts as time off.",
    tag: 'new',
  },
  {
    date: '2026-08-25',
    title: 'End an exercise early',
    body: 'Two sets was enough today? Tap "Done with this exercise" — it keeps everything you logged and records it as a choice rather than a shortfall.',
    tag: 'new',
  },
  {
    date: '2026-08-25',
    title: 'Suggestion box',
    body: 'New Ideas tab. Leave a request or a gripe, see what everyone else has asked for, and watch items move from new to planned to shipped.',
    tag: 'new',
  },
  {
    date: '2026-08-25',
    title: 'Nudges when you have been away',
    body: 'If a week passes with nothing logged, you will get a reminder — and it explains what is actually happening to your muscle at one, two, three and four weeks, plus how to come back.',
    tag: 'new',
  },
  {
    date: '2026-08-11',
    title: 'Accurate workout duration',
    body: 'Session length is now tracked on the server, so checking the dashboard mid-workout (or the app restarting) no longer restarts the clock and under-reports your time.',
    tag: 'fix',
  },
  {
    date: '2026-08-11',
    title: 'More reliable rest alerts',
    body: 'The rest notification is now queued the moment your rest starts instead of when you leave the app, so it no longer gets lost if the phone freezes the page on the way out.',
    tag: 'fix',
  },
  {
    date: '2026-08-11',
    title: 'Reopen keeps your exercises',
    body: 'Reopening a workout you added exercises to mid-session now restores them along with everything you logged.',
    tag: 'fix',
  },
  {
    date: '2026-08-11',
    title: 'Set input safeguards',
    body: 'Impossible values (negative weights or reps, absurd loads) are now rejected instead of quietly saved, so they can\'t skew your estimated 1RMs or totals.',
    tag: 'fix',
  },
  {
    date: '2026-08-10',
    title: 'Year in Review',
    body: 'Your training year as a tap-through recap — totals, biggest strength jumps, and a title. Opens each December; save the card to keep it.',
    tag: 'new',
  },
  {
    date: '2026-08-10',
    title: 'Timezone-aware dates',
    body: 'The app now uses your device\'s real timezone instead of a fixed offset, so late-night sessions land on the correct day (and the correct year).',
    tag: 'fix',
  },
  {
    date: '2026-08-10',
    title: 'Unilateral sets count once',
    body: 'A left + right pair now counts as one working set in your summary and weekly volume, instead of two. Expect single-arm volume to read lower — and truer.',
    tag: 'fix',
  },
  {
    date: '2026-08-10',
    title: 'More hammer curls',
    body: 'Added preacher (dumbbell, EZ bar, machine), standing, seated, incline, and machine hammer curl variations.',
    tag: 'new',
  },
  {
    date: '2026-08-10',
    title: 'No more buzzing mid-workout',
    body: 'The rest-timer notification no longer fires while you already have the app open.',
    tag: 'fix',
  },
  {
    date: '2026-08-09',
    title: 'Drag to reorder',
    body: 'Grab the grip handle to drag an exercise up or down; completed exercises stay locked in place.',
    tag: 'improved',
  },
  {
    date: '2026-08-09',
    title: 'Plan any month',
    body: 'The calendar now loads past and future months, so you can review history or schedule ahead.',
    tag: 'improved',
  },
];

export function recentChangelog(): ChangelogEntry[] {
  return CHANGELOG.slice(0, WHATS_NEW_LIMIT);
}
