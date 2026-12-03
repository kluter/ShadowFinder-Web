# Makes assets/night-lights.png: NASA's Black Marble (VIIRS, 2016) from GIBS as one Web Mercator
# world image of city lights alone, for the night side of the map (see "Night lights" in js/script.js).
#
# The tiles of one zoom level are stitched together: zoom 4 is 16 x 16 tiles, 4096 x 4096 px, about
# 10 km per pixel at the equator. The app repaints the whole image whenever the moment changes, so
# its memory grows with the square of the width: 64 MB at 4096 px, 256 MB at 8192. Black Marble also shows the land under the lights in dim blue (and moonlit snow and
# desert in a brighter blue-white), so only the lights are kept: their warmth (red and green over
# blue) becomes the alpha, their colour is pushed to full strength. The base map then shows
# between them.
#
# Run once from the repository root (Windows PowerShell 5.1 or later):
#   powershell -ExecutionPolicy Bypass -File tools\make-night-lights.ps1 [-Zoom 4]

param([int]$Zoom = 4)
$ErrorActionPreference = 'Stop'
$Z = $Zoom; $TILE = 256; $N = 1 -shl $Z; $W = $TILE * $N
$url = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{0}/{1}/{2}.png'
$out = Join-Path (Get-Location) 'assets\night-lights.png'

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices;
public static class NightLights {
    public static void ToLights(Bitmap bmp) {
        var r = new Rectangle(0, 0, bmp.Width, bmp.Height);
        var data = bmp.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        var px = new byte[data.Stride * bmp.Height];
        Marshal.Copy(data.Scan0, px, 0, px.Length);
        for (int o = 0; o < px.Length; o += 4) {          // BGRA in memory
            int b = px[o], g = px[o + 1], rd = px[o + 2];
            // blue counts against: moonlit snow and desert are bright too, but blue-white
            double a = Math.Min(255, Math.Max(0, (rd + g - 1.2 * b - 20) * 1.5));
            if (a < 1) { px[o] = px[o + 1] = px[o + 2] = px[o + 3] = 0; continue; }
            double m = Math.Max(Math.Max(rd, g), Math.Max(b, 1));
            px[o] = (byte)(b * 255 / m); px[o + 1] = (byte)(g * 255 / m); px[o + 2] = (byte)(rd * 255 / m);
            px[o + 3] = (byte)a;
        }
        Marshal.Copy(px, 0, data.Scan0, px.Length);
        bmp.UnlockBits(data);
    }
}
'@

$world = New-Object System.Drawing.Bitmap $W, $W, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($world)
$web = New-Object System.Net.WebClient
for ($y = 0; $y -lt $N; $y++) {
    for ($x = 0; $x -lt $N; $x++) {
        # a tile now and then comes back as something other than an image: try it again
        $img = $null
        for ($try = 1; -not $img; $try++) {
            $bytes = $web.DownloadData(($url -f $Z, $y, $x))
            try { $img = [System.Drawing.Image]::FromStream((New-Object System.IO.MemoryStream (, $bytes))) }
            catch {
                if ($try -ge 3) { throw "Tile z$Z y$y x$x is not an image ($($web.ResponseHeaders['Content-Type']), $($bytes.Length) bytes)" }
                Start-Sleep -Seconds 2
            }
        }
        $g.DrawImage($img, $x * $TILE, $y * $TILE, $TILE, $TILE)
        $img.Dispose()
    }
}
$g.Dispose()
[NightLights]::ToLights($world)
$world.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$world.Dispose()
"Wrote $out ({0:N0} bytes)" -f (Get-Item $out).Length
