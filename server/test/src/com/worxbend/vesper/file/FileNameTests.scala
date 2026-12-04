package com.worxbend.vesper.file

class FileNameTests extends munit.FunSuite:
  test("web documents and runnable programs are blocked by extension, in any case"):
    val blocked = Vector("a.xhtml", "a.XHT", "a.svgz", "a.hta", "a.scr", "a.ps1", "a.vbs", "a.lnk", "a.msix", "a.AppImage")
    blocked.foreach(name => assert(FileName.isBlocked(name), name))

  test("ordinary documents and images are allowed"):
    Vector("notes.txt", "photo.png", "report.pdf", "data.xml").foreach(name => assert(!FileName.isBlocked(name), name))
