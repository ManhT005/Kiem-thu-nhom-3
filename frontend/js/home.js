// home.js
document.addEventListener("DOMContentLoaded", () => {
  const productList = document.getElementById("productList");
  const productLoadMessage = document.getElementById("productLoadMessage");
  let allProducts = [];

  // ---------------- LOAD PRODUCTS ----------------
  async function loadProducts() {
    try {
      const res = await fetch("/api/products");
      if (!res.ok) throw new Error(`Product list request failed with status ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.products)) throw new Error("Product list response is invalid");
      allProducts = data.products;
      if (productLoadMessage) {
        productLoadMessage.textContent = "";
        productLoadMessage.hidden = true;
      }
      renderProducts(allProducts);
    } catch (err) {
      console.error("Product list unavailable:", err);
      allProducts = [];
      renderProducts(allProducts);
      if (productLoadMessage) {
        productLoadMessage.textContent = "Không thể tải danh sách sản phẩm. Vui lòng thử lại.";
        productLoadMessage.hidden = false;
      }
    }
  }

  function renderProducts(products) {
    if (!productList) return;
    productList.replaceChildren();

    products.forEach((p) => {
      const productId = Number(p.maSP);
      if (!Number.isSafeInteger(productId) || productId < 1) return;
      const div = document.createElement("div");
      div.className = "product-card";

      const image = document.createElement("img");
      image.src = window.safeAssetUrl(p.anhSP);
      image.className = "product-img";
      image.alt = String(p.tenSP ?? "");
      const title = document.createElement("h3");
      title.textContent = String(p.tenSP ?? "");
      const price = document.createElement("p");
      price.textContent = `${Number(p.gia).toLocaleString()} VND`;
      div.append(image, title, price);

      // CLICK → TRANG CHI TIẾT
      div.addEventListener("click", () => {
        window.location.href = `/products/${productId}`;
      });

      productList.appendChild(div);
    });
  }

  loadProducts();
});
