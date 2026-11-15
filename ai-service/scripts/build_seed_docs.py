"""Generates the sample knowledge-base documents in <repo>/seed/knowledge/.

    uv run python scripts/build_seed_docs.py

The generated files are committed, so this only needs re-running when the policy
text below changes. The policies describe the demo shop ("Brightcart") and match
the rules the backend enforces (48-hour cancellation window, 30-day refund window).
One file of each supported type is produced so every loader gets exercised.
"""

from datetime import UTC, datetime
from pathlib import Path

from docx import Document
from fpdf import FPDF

OUTPUT_DIR = Path(__file__).resolve().parents[2] / "seed" / "knowledge"

# ---------------------------------------------------------------------------
# Content (plain ASCII so the PDF core fonts can render it)
# ---------------------------------------------------------------------------

REFUND_POLICY: list[tuple[str, list[str]]] = [
    (
        "1. Refund window",
        [
            "You can request a refund within 30 days of the date your order was delivered. "
            "Requests made after 30 days cannot be accepted, except for items covered by the warranty.",
        ],
    ),
    (
        "2. Item condition",
        [
            "Items must be returned in their original condition, with the original packaging and all "
            "included accessories, manuals and cables.",
            "Items that are damaged through misuse, or that are missing parts, may receive a partial "
            "refund or be refused.",
        ],
    ),
    (
        "3. How to request a refund",
        [
            "Ask the Brightcart support assistant in chat, or open the Orders page, select the order and "
            "choose Request refund. You will need your order number and a short reason.",
            "Each order can have one open refund request at a time.",
        ],
    ),
    (
        "4. Review and refund status",
        [
            "Refund requests are reviewed within 2 business days. A request moves through these "
            "statuses: Pending (waiting for review), Approved (the refund will be paid), Rejected "
            "(the request was declined) and Processed (the money has been sent).",
        ],
    ),
    (
        "5. When you will receive your money",
        [
            "Once a refund is approved, it is sent to your original payment method within 5 to 7 "
            "business days. Your bank or card provider may take a further 2 to 3 business days to show "
            "it on your statement.",
            "Refunds cannot be sent to a different card or account than the one used to pay.",
        ],
    ),
    (
        "6. Partial refunds",
        [
            "If you return only some of the items in an order, you are refunded for those items only. "
            "The refund can never be more than the amount you paid for the order.",
        ],
    ),
    (
        "7. Damaged, defective or wrong items",
        [
            "If an item arrives damaged, is defective, or is not what you ordered, you are entitled to a "
            "full refund or a replacement. Report it within 7 days of delivery. We may ask for a photo.",
            "Return shipping is free in these cases: we email you a prepaid return label.",
        ],
    ),
    (
        "8. Return shipping costs",
        [
            "If you return an item because you changed your mind, a return shipping fee of 6.95 USD is "
            "deducted from your refund. There is no restocking fee.",
        ],
    ),
    (
        "9. Items that cannot be refunded",
        [
            "Gift cards and items marked Final Sale cannot be refunded. Express shipping fees are not "
            "refunded unless the delay or error was caused by Brightcart.",
        ],
    ),
    (
        "10. Cancelled orders and exchanges",
        [
            "Orders that are cancelled before shipping are refunded in full automatically. You do not "
            "need to submit a refund request for a cancelled order.",
            "We do not offer direct exchanges. To swap an item, request a refund and place a new order.",
        ],
    ),
]

SHIPPING_INTRO = (
    "This policy explains how and when Brightcart orders are shipped, what delivery costs, and what "
    "to do if something goes wrong with a delivery."
)

SHIPPING_OPTIONS = [
    ("Shipping option", "Delivery time", "Cost"),
    ("Standard", "3 to 5 business days", "4.99 USD, free on orders over 50 USD"),
    ("Express", "1 to 2 business days", "14.99 USD"),
]

SHIPPING_POLICY: list[tuple[str, list[str]]] = [
    (
        "Processing time",
        [
            "Orders are processed within 1 business day. Orders placed after 2 pm Eastern Time, or on "
            "weekends and public holidays, are processed on the next business day.",
            "Delivery times are counted from the day the order ships, not the day it was placed.",
        ],
    ),
    (
        "Where we ship",
        [
            "We ship to all 50 US states. Deliveries to Alaska and Hawaii take an additional 2 to 3 "
            "business days. We do not currently ship internationally.",
            "Express shipping is not available for PO boxes.",
        ],
    ),
    (
        "Carriers and tracking",
        [
            "Orders are delivered by UPS, FedEx, DHL or USPS. As soon as your order ships we email you "
            "the tracking number, and it also appears on the order page.",
            "Tracking information can take up to 24 hours to update after the label is created.",
        ],
    ),
    (
        "Changing the delivery address",
        [
            "The delivery address can only be changed before the order ships. Contact support as soon "
            "as possible. Once an order is with the carrier the address cannot be changed.",
        ],
    ),
    (
        "Late, lost or missing packages",
        [
            "If tracking shows Delivered but you have not received the package, check with neighbours "
            "and wait 24 hours, as carriers sometimes mark packages delivered early. If it still has "
            "not arrived, contact support within 7 days of the delivery date.",
            "If tracking has not updated for 7 days, the package is treated as lost. Contact support and "
            "we will send a replacement or refund the order in full.",
        ],
    ),
    (
        "Packages damaged in transit",
        [
            "If a package arrives damaged, report it within 7 days of delivery with a photo of the item "
            "and the packaging. We will replace the item or refund it at no cost to you.",
        ],
    ),
]

CANCELLATION_POLICY = """BRIGHTCART ORDER CANCELLATION POLICY

When an order can be cancelled

You can cancel an order within 48 hours of placing it, as long as it has not shipped yet. In practice this means the order status is still Pending or Processing and the carrier has not picked the package up.

Once an order has shipped it can no longer be cancelled. You can either refuse the delivery, or wait for the order to arrive and then request a refund under the Refund Policy.

Orders older than 48 hours cannot be cancelled even if they have not shipped, because they are already being prepared by the warehouse. Contact support if you need help with such an order.

How to cancel

Ask the Brightcart support assistant in chat to cancel the order. The assistant checks whether the order is eligible, tells you the refund amount, and asks you to confirm before anything is cancelled. You can also cancel from the Orders page by selecting the order and choosing Cancel order.

A cancellation always applies to the whole order. It is not possible to cancel individual items. To remove one item, cancel the order and place a new one.

What happens after cancellation

A cancelled order is refunded in full automatically. The refund is approved immediately and is sent to your original payment method within 5 to 7 business days. You do not need to submit a refund request.

A cancelled order cannot be reinstated. If you change your mind, place a new order.

When Brightcart cancels an order

Brightcart may cancel an order if the payment could not be completed, if an item is out of stock, or if the order is flagged for suspected fraud. You are notified by email and refunded in full.
"""

FAQ = """BRIGHTCART FREQUENTLY ASKED QUESTIONS

Q: What payment methods do you accept?
A: We accept Visa, Mastercard, American Express, PayPal and Apple Pay. We do not accept cash on delivery, cheques or bank transfers.

Q: Is there a warranty on products?
A: Yes. All electronics sold by Brightcart come with a 1-year limited warranty that starts on the delivery date. It covers manufacturing defects. It does not cover accidental damage, water damage (unless the product is rated as water resistant), or normal wear and tear. To make a warranty claim, open a support ticket with your order number and a description of the fault.

Q: When is customer support available?
A: The Brightcart support assistant is available in chat 24 hours a day, 7 days a week. Our human support team works Monday to Friday, 9 am to 6 pm Eastern Time. Support tickets are answered within 1 business day, and urgent tickets within 4 business hours.

Q: How do I talk to a human?
A: Ask the support assistant to connect you with a person. It will open a ticket and hand the conversation over to our support team, who will reply during support hours.

Q: Can I change or add items to an order after placing it?
A: No. Items cannot be added to or removed from an order once it is placed. If the order is still within the 48-hour cancellation window and has not shipped, cancel it and place a new order.

Q: How do I reset my password?
A: Select Forgot password on the login page and follow the link we email you. The link is valid for 1 hour. To change the email address on your account, contact support.

Q: Do you price match?
A: If Brightcart lowers the price of an item within 14 days of your purchase, contact support and we will refund the difference. We do not match other retailers' prices.

Q: How do promo codes work?
A: One promo code can be used per order. A code must be entered at checkout and cannot be applied to an order after it has been placed. Promo codes cannot be used to buy gift cards.

Q: Do gift cards expire?
A: No. Brightcart gift cards never expire. They cannot be refunded or exchanged for cash.

Q: Where can I find my invoice?
A: Open the Orders page, select the order and choose Download invoice. Invoices are available as soon as the order has shipped.

Q: Is it safe to share my details in chat?
A: The support assistant will never ask for your password, your full card number or your card security code. Do not share them in chat. You only need your order number.
"""


# ---------------------------------------------------------------------------
# Writers
# ---------------------------------------------------------------------------


def build_refund_pdf(path: Path) -> None:
    pdf = FPDF(format="A4")
    pdf.set_margins(left=20, top=20, right=20)
    pdf.set_auto_page_break(auto=True, margin=20)
    pdf.set_title("Brightcart Refund Policy")
    pdf.set_creation_date(datetime(2026, 1, 1, tzinfo=UTC))  # fixed, so rebuilding does not change the file
    pdf.add_page()

    pdf.set_font("Helvetica", "B", 18)
    pdf.multi_cell(0, 10, "Brightcart Refund Policy", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 11)
    pdf.multi_cell(
        0,
        6,
        "This policy explains when you can get your money back for a Brightcart order, how to ask "
        "for a refund, and how long it takes.",
        new_x="LMARGIN",
        new_y="NEXT",
    )

    for number, (heading, paragraphs) in enumerate(REFUND_POLICY, start=1):
        if number == 6:  # keep the document at two pages, to exercise page-level citations
            pdf.add_page()
        pdf.ln(4)
        pdf.set_font("Helvetica", "B", 13)
        pdf.multi_cell(0, 8, heading, new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 11)
        for paragraph in paragraphs:
            pdf.multi_cell(0, 6, paragraph, new_x="LMARGIN", new_y="NEXT")
            pdf.ln(2)

    pdf.output(str(path))


def build_shipping_docx(path: Path) -> None:
    document = Document()
    document.core_properties.title = "Brightcart Shipping Policy"
    document.core_properties.created = datetime(2026, 1, 1, tzinfo=UTC)
    document.core_properties.modified = datetime(2026, 1, 1, tzinfo=UTC)

    document.add_heading("Brightcart Shipping Policy", level=0)
    document.add_paragraph(SHIPPING_INTRO)

    document.add_heading("Shipping options and costs", level=1)
    table = document.add_table(rows=len(SHIPPING_OPTIONS), cols=3)
    table.style = "Table Grid"
    for row, values in zip(table.rows, SHIPPING_OPTIONS, strict=True):
        for cell, value in zip(row.cells, values, strict=True):
            cell.text = value

    for heading, paragraphs in SHIPPING_POLICY:
        document.add_heading(heading, level=1)
        for paragraph in paragraphs:
            document.add_paragraph(paragraph)

    document.save(str(path))


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    build_refund_pdf(OUTPUT_DIR / "refund-policy.pdf")
    build_shipping_docx(OUTPUT_DIR / "shipping-policy.docx")
    (OUTPUT_DIR / "cancellation-policy.txt").write_text(CANCELLATION_POLICY, encoding="utf-8")
    (OUTPUT_DIR / "faq.txt").write_text(FAQ, encoding="utf-8")

    for file in sorted(OUTPUT_DIR.iterdir()):
        print(f"{file.stat().st_size:>8} bytes  {file.relative_to(OUTPUT_DIR.parents[1])}")


if __name__ == "__main__":
    main()
