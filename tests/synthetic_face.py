from PIL import Image, ImageDraw


def synthetic():
    face = Image.new("RGB", (400, 400), "#d5e3ef")
    d = ImageDraw.Draw(face)
    d.ellipse((56, 4, 344, 370), "#493331")
    d.ellipse((155, 272, 245, 454), "#ce9381")
    d.ellipse((76, 42, 324, 362), "#f2bb95")
    for x in (150, 250):
        d.ellipse((x - 30, 168, x + 30, 192), "#aa755e")
        d.ellipse((x - 27, 170, x + 27, 191), "#fff6e7")
        d.ellipse((x - 11, 169, x + 11, 191), "#654031")
        d.ellipse((x - 7, 170, x + 7, 185), "black")
        d.ellipse((x - 6, 173, x - 2, 177), "white")
        d.arc((x - 37, 140, x + 35, 172), 186, 345, "#563424", 8)
    d.polygon([(200, 175), (179, 230), (199, 237)], "#d7967a")
    d.arc((181, 219, 219, 239), 20, 160, "#b5715b", 5)
    d.ellipse((190, 230, 196, 234), "#633737")
    d.ellipse((205, 230, 211, 234), "#633737")
    d.ellipse((154, 264, 246, 284), "#a64f4a")
    d.arc((154, 257, 246, 276), 8, 172, "#582722", 3)
    return face


if __name__ == "__main__":
    import sys

    synthetic().save(sys.argv[1])
