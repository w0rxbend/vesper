package com.worxbend.vesper.message

class SearchTextTests extends munit.FunSuite:
  test("emphasis and inline code keep their words and drop the markers"):
    assertEquals(SearchText.from("**bold** _italic_ ~~gone~~ `x < y`"), "bold italic gone x < y")

  test("inline code stays literal"):
    assertEquals(SearchText.from("`**not bold**`"), "**not bold**")

  test("a link keeps its label and the host, not the user, path, or query"):
    val source = "[**docs**](https://user:s3cret@Example.COM:8443/hiddenzebra?token=1)"
    assertEquals(SearchText.from(source), "docs example.com")

  test("a bare URL becomes its host and trailing punctuation stays"):
    assertEquals(SearchText.from("see https://example.com/hiddenzebra."), "see example.com.")

  test("a mailto link keeps the label and the domain"):
    assertEquals(SearchText.from("[ada](mailto:Ada@Example.com)"), "ada example.com")

  test("an unsafe link stays as written"):
    assertEquals(SearchText.from("[a](javascript:alert(1))"), "[a](javascript:alert(1))")

  test("a fenced block keeps the code and drops the fence"):
    assertEquals(SearchText.from("```\n<b>**x**</b>\n```"), "<b>**x**</b>")

  test("a list keeps the item text and drops the markers"):
    assertEquals(SearchText.from("- one\n- two\n\n1. first\n2. second"), "one two first second")

  test("snake case stays a word"):
    assertEquals(SearchText.from("call snake_case_name now"), "call snake_case_name now")

  test("a backslash escape keeps the escaped character"):
    assertEquals(SearchText.from("\\*not\\*"), "*not*")

  test("snippet markers are removed"):
    assertEquals(SearchText.from("ca\u0002fé\u0003"), "café")

  test("a line break becomes a space"):
    assertEquals(SearchText.from("line one\nline two"), "line one line two")

  test("a message body drops snippet markers and keeps the markdown"):
    assertEquals(MessageFields.body("**a\u0002b\u0003**"), Right("**ab**"))

  test("a body that is only snippet markers is invalid"):
    assertEquals(MessageFields.body("\u0002\u0003"), Left(MessageRefusal.Invalid(MessageRefusal.InvalidBody)))
