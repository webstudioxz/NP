import unittest

from recipe_parser import parse_prescription


class RecipeParserTests(unittest.TestCase):
    def test_extracts_both_eyes_and_requires_review(self):
        result = parse_prescription([
            "OD -1.25 -0.50 180",
            "OI -0.75 -0.25 90",
        ], [0.98, 0.97])

        self.assertEqual(result["eyes"]["OD"]["sphere"], -1.25)
        self.assertEqual(result["eyes"]["OD"]["cylinder"], -0.5)
        self.assertEqual(result["eyes"]["OD"]["axis"], 180)
        self.assertEqual(result["eyes"]["OI"]["axis"], 90)
        self.assertTrue(result["review_required"])
        self.assertEqual(result["status"], "needs_owner_review")

    def test_comma_decimal(self):
        result = parse_prescription(["OD +1,25 -0,50 90"])
        self.assertEqual(result["eyes"]["OD"]["sphere"], 1.25)

    def test_unclear_text_never_invents_values(self):
        result = parse_prescription(["Receta óptica ilegible"])
        self.assertIsNone(result["eyes"]["OD"])
        self.assertIsNone(result["eyes"]["OI"])
        self.assertEqual(result["status"], "needs_manual_review")
        self.assertTrue(result["review_required"])


if __name__ == "__main__":
    unittest.main()
