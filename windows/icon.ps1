Add-Type -AssemblyName System.Drawing
$ico=[IO.BinaryWriter]::new([IO.File]::Create((Join-Path $PSScriptRoot '.tools\axy.ico')))
$sizes=16,24,32,48,64,128,256
$ico.Write([uint16]0); $ico.Write([uint16]1); $ico.Write([uint16]$sizes.Count)
$offset=6+16*$sizes.Count
$images=@()
foreach ($n in $sizes) {
  $bmp=[Drawing.Bitmap]::new($n,$n)
  $g=[Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode='AntiAlias'; $g.ScaleTransform(($n/256.0),($n/256.0))
  $box=[Drawing.Drawing2D.GraphicsPath]::new()
  $box.AddArc(0,0,96,96,180,90); $box.AddArc(160,0,96,96,270,90)
  $box.AddArc(160,160,96,96,0,90); $box.AddArc(0,160,96,96,90,90); $box.CloseFigure()
  $g.FillPath([Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(14,15,19)),$box)
  $silver=[Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Rectangle]::new(0,30,256,188),[Drawing.Color]::White,[Drawing.Color]::FromArgb(156,166,182),82.0)
  $g.FillPolygon($silver,[Drawing.Point[]]@('33,209','113,42','143,42','223,209','183,209','128,90','73,209'))
  $g.FillPolygon($silver,[Drawing.Point[]]@('96,188','111,156','145,156','160,188'))
  $ms=[IO.MemoryStream]::new(); $bmp.Save($ms,[Drawing.Imaging.ImageFormat]::Png)
  $images+=,($ms.ToArray())
  $ico.Write([byte]($n%256)); $ico.Write([byte]($n%256)); $ico.Write([uint16]0); $ico.Write([uint16]1); $ico.Write([uint16]32)
  $ico.Write([uint32]$ms.Length); $ico.Write([uint32]$offset); $offset+=$ms.Length
  $g.Dispose(); $bmp.Dispose(); $box.Dispose(); $silver.Dispose(); $ms.Dispose()
}
foreach ($image in $images) { $ico.Write([byte[]]$image) }
$ico.Dispose()
