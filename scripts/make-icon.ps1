$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $root 'output/imagegen/doujin-audio-icon-20261129.png'
$desktopPublic = Join-Path $root 'public'
$mobilePublic = Join-Path $root 'mobile/public'
$androidRes = Join-Path $root 'mobile/android/app/src/main/res'
$backgroundColor = [System.Drawing.ColorTranslator]::FromHtml('#280922')

if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
    throw "Missing icon source: $sourcePath"
}

function New-ScaledPng {
    param(
        [System.Drawing.Image] $Source,
        [int] $Size,
        [string] $Path,
        [double] $ArtScale = 1.0,
        [bool] $Circular = $false,
        [bool] $FillBackground = $false
    )

    $bitmap = [System.Drawing.Bitmap]::new($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
        $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphics.Clear([System.Drawing.Color]::Transparent)
        if ($Circular) {
            $clip = [System.Drawing.Drawing2D.GraphicsPath]::new()
            try {
                $clip.AddEllipse(0, 0, $Size, $Size)
                $graphics.SetClip($clip)
            } finally { $clip.Dispose() }
        }
        if ($FillBackground) {
            $brush = [System.Drawing.SolidBrush]::new($backgroundColor)
            try { $graphics.FillRectangle($brush, 0, 0, $Size, $Size) }
            finally { $brush.Dispose() }
        }

        # Generated artwork has stray magenta pixels in the outermost 12 px.
        # A symmetric crop keeps the rounded-square body and its composition.
        $crop = 12
        $sourceRect = [System.Drawing.Rectangle]::new(
            $crop, $crop, $Source.Width - 2 * $crop, $Source.Height - 2 * $crop
        )
        $artSize = [single]($Size * $ArtScale)
        $margin = [single](($Size - $artSize) / 2)
        $destRect = [System.Drawing.RectangleF]::new($margin, $margin, $artSize, $artSize)
        $graphics.DrawImage($Source, $destRect, $sourceRect, [System.Drawing.GraphicsUnit]::Pixel)
        $parent = Split-Path -Parent $Path
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

function New-Ico {
    param([string[]] $PngPaths, [int[]] $Sizes, [string] $Path)
    if ($PngPaths.Count -ne $Sizes.Count) { throw 'ICO sizes do not match PNG paths.' }
    $images = [System.Collections.Generic.List[byte[]]]::new()
    foreach ($pngPath in $PngPaths) { $images.Add([System.IO.File]::ReadAllBytes($pngPath)) }
    $stream = [System.IO.File]::Create($Path)
    $writer = [System.IO.BinaryWriter]::new($stream)
    try {
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$images.Count)
        $offset = 6 + 16 * $images.Count
        for ($i = 0; $i -lt $images.Count; $i++) {
            $dimension = if ($Sizes[$i] -eq 256) { 0 } else { $Sizes[$i] }
            $writer.Write([byte]$dimension)
            $writer.Write([byte]$dimension)
            $writer.Write([byte]0)
            $writer.Write([byte]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$images[$i].Length)
            $writer.Write([uint32]$offset)
            $offset += $images[$i].Length
        }
        foreach ($image in $images) { $writer.Write($image) }
    } finally {
        $writer.Dispose()
        $stream.Dispose()
    }
}

function New-SplashPng {
    param([System.Drawing.Image] $Source, [string] $Path)
    $old = [System.Drawing.Bitmap]::new($Path)
    try {
        $width = $old.Width
        $height = $old.Height
    } finally { $old.Dispose() }

    $bitmap = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear($backgroundColor)
        $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $artSize = [int]([Math]::Round([Math]::Min($width, $height) * 0.30))
        $destRect = [System.Drawing.Rectangle]::new(
            [int](($width - $artSize) / 2), [int](($height - $artSize) / 2), $artSize, $artSize
        )
        $crop = 12
        $sourceRect = [System.Drawing.Rectangle]::new(
            $crop, $crop, $Source.Width - 2 * $crop, $Source.Height - 2 * $crop
        )
        $graphics.DrawImage($Source, $destRect, $sourceRect, [System.Drawing.GraphicsUnit]::Pixel)
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

$source = [System.Drawing.Bitmap]::new($sourcePath)
$temporary = Join-Path $root ('.icon-build-' + [guid]::NewGuid().ToString('N'))
$desktopFrames = @()
try {
    if ($source.Width -ne $source.Height -or $source.Width -lt 512) {
        throw 'Icon source must be a square PNG of at least 512 px.'
    }
    New-Item -ItemType Directory -Path $temporary -Force | Out-Null

    $desktopSizes = @(16, 24, 32, 48, 64, 128, 256)
    foreach ($size in $desktopSizes) {
        $frame = Join-Path $temporary "icon-$size.png"
        New-ScaledPng -Source $source -Size $size -Path $frame
        $desktopFrames += $frame
    }
    New-ScaledPng -Source $source -Size 512 -Path (Join-Path $desktopPublic 'icon.png')
    New-Item -ItemType Directory -Path $mobilePublic -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $desktopPublic 'icon.png') -Destination (Join-Path $mobilePublic 'icon.png') -Force
    New-Ico -PngPaths $desktopFrames -Sizes $desktopSizes -Path (Join-Path $desktopPublic 'icon.ico')

    $densities = @(
        @{ Name = 'mdpi'; Scale = 1.0 },
        @{ Name = 'hdpi'; Scale = 1.5 },
        @{ Name = 'xhdpi'; Scale = 2.0 },
        @{ Name = 'xxhdpi'; Scale = 3.0 },
        @{ Name = 'xxxhdpi'; Scale = 4.0 }
    )
    foreach ($density in $densities) {
        $destination = Join-Path $androidRes "mipmap-$($density.Name)"
        $launcherSize = [int](48 * $density.Scale)
        $foregroundSize = [int](108 * $density.Scale)
        New-ScaledPng -Source $source -Size $launcherSize -Path (Join-Path $destination 'ic_launcher.png') -FillBackground $true
        New-ScaledPng -Source $source -Size $launcherSize -Path (Join-Path $destination 'ic_launcher_round.png') -Circular $true -FillBackground $true
        New-ScaledPng -Source $source -Size $foregroundSize -Path (Join-Path $destination 'ic_launcher_foreground.png') -ArtScale (72.0 / 108.0)
    }
    Get-ChildItem -LiteralPath $androidRes -Recurse -File -Filter 'splash.png' | ForEach-Object {
        New-SplashPng -Source $source -Path $_.FullName
    }
    Write-Output 'Generated Windows, web, and Android icons from doujin-audio-icon-20261129.png.'
} finally {
    $source.Dispose()
    foreach ($frame in $desktopFrames) {
        if (Test-Path -LiteralPath $frame -PathType Leaf) { Remove-Item -LiteralPath $frame -Force }
    }
    if (Test-Path -LiteralPath $temporary -PathType Container) {
        $resolved = (Resolve-Path -LiteralPath $temporary).Path
        if (-not $resolved.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Temporary icon output escaped the project directory.'
        }
        Remove-Item -LiteralPath $temporary -Force
    }
}
