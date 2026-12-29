import PlimailKit
import Testing

@Suite("An email laid out from the height of its window")
struct WindowHeightUnitsTests {
    @Test("The lengths of a style attribute and of a style sheet become pixels")
    func pixels() {
        #expect(
            WindowHeightUnits.fixed(inHTML: #"<div style="min-height:100vh;width:50vw">a</div>"#)
                == #"<div style="min-height:700.00px;width:50vw">a</div>"#)
        #expect(
            WindowHeightUnits.fixed(inHTML: "<style>\n.a{height:calc(50VH - 20px)}\n.b{height:12.5dvh}</style>")
                == "<style>\n.a{height:calc(350.00px - 20px)}\n.b{height:87.50px}</style>")
        #expect(WindowHeightUnits.fixed(inCSS: "a{top:-10svh;left:.5vmax}") == "a{top:-70.00px;left:3.50px}")
    }

    @Test("The text, the names and the colours stay")
    func untouched() {
        for html in ["<p>100vh is a length</p>", #"<p class="h100vh" style="color:#10vh">x</p>"#, "<style>.w-100vh{margin:0}</style>"] {
            #expect(WindowHeightUnits.fixed(inHTML: html) == html)
        }
    }
}
