class SkinCheckApiError(Exception):
    """Local, HTTP, business or task failure with safe diagnostic fields."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        http_status: int | None = None,
        business_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.http_status = http_status
        self.business_code = business_code
