// LinHawk desktop layout - Plasma 6 desktop scripting (run by apply-layout.sh).
//
// Builds the Mac Island Dock arrangement from Windhawk:
//   top bar : launcher | global menu | ... island ... | tray
//   bottom  : floating, centred dock (launchpad + LinHawk Dock), dodges windows
//
// apply-layout.sh replaces the @TOKENS@ below before running it.

var REPLACE_PANELS = @REPLACE_PANELS@;
var ICON_SIZE = @ICON_SIZE@;
var MAX_SCALE = @MAX_SCALE@;

if (REPLACE_PANELS) {
    panels().forEach(function (p) { p.remove(); });
}

// ---- top bar: menu bar with the island in the middle ----------------------
var top = new Panel("org.kde.panel");
top.location = "top";
top.height = Math.round(gridUnit * 1.7);
try { top.floating = false; } catch (e) {}

top.addWidget("org.kde.plasma.kickoff");
top.addWidget("org.kde.plasma.appmenu");
top.addWidget("org.kde.plasma.panelspacer");
var island = top.addWidget("org.linhawk.island");
top.addWidget("org.kde.plasma.panelspacer");
top.addWidget("org.linhawk.charging");
top.addWidget("org.kde.plasma.systemtray");

// ---- dock ------------------------------------------------------------------
var dock = new Panel("org.kde.panel");
dock.location = "bottom";
// Room for the magnified icons plus the running dots.
dock.height = Math.round(ICON_SIZE * MAX_SCALE / 100) + 10;
dock.alignment = "center";
try { dock.lengthMode = "fit"; } catch (e) {}
try { dock.floating = true; } catch (e) {}
try { dock.hiding = "dodgewindows"; } catch (e) {}   // the mod's "Hybrid" auto-hide

dock.addWidget("org.kde.plasma.kickerdash");          // Launchpad
var tasks = dock.addWidget("org.linhawk.dock");
tasks.currentConfigGroup = ["General"];
tasks.writeConfig("iconSize", ICON_SIZE);
tasks.writeConfig("maxScale", MAX_SCALE);

print("LinHawk layout applied: top bar with island, bottom dock.");
