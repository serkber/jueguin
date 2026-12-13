# Generates the AI art of the "El Pergamino en Blanco" ninja game (needs ComfyUI running, see AGENTS.md "AI Pixel Art").
# Each line: prompt, name, fit (tiles). 3 variants each; the chosen ones are copied into public/assets/game/.
$items = @(
  @('ancient glowing paper scroll of destiny tied with a red ribbon, resting on a small stone pedestal', 'destiny-scroll', '1x2'),
  @('red japanese torii shrine gate, front view', 'torii-gate', '3x3'),
  @('straw training dummy on a wooden post, ninja dojo', 'training-dummy', '1x2'),
  @('stone shrine altar with candles', 'shrine-altar', '2x2'),
  @('japanese stone lantern toro, glowing warm light', 'stone-lantern', '1x2'),
  @('magic barrier stone with glowing blue runes, sealed', 'rune-seal', '2x2'),
  @('ancient bronze key with a jade gem', 'jade-key', '1x1'),
  @('small clay pot, breakable, japanese style', 'clay-pot', '1x1')
)
$seed = 7000
foreach ($it in $items) {
  npm.cmd run art -- $it[0] --name $it[1] --fit $it[2] --count 3 --seed $seed
  if ($LASTEXITCODE -ne 0) { Write-Output "FAILED: $($it[1])" }
  $seed += 100
}
