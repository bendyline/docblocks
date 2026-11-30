---
title: What Happens When a Web Page Loads
---

# What Happens When a Web Page Loads

You type an address, press Enter, and a moment later a page appears. In that moment dozens of machines exchange hundreds of messages. This guide follows one page load from start to finish, for readers who build websites and want to know where the time goes. It assumes you know what a URL is, and not much more.

## The address

Everything starts with the URL, for example `https://shop.example.com/products/tents`. The browser splits it into parts: the scheme (`https`), which says how to talk to the server; the host name (`shop.example.com`), which says which server; and the path (`/products/tents`), which says which page on that server. Before anything is sent, the browser checks its cache. If it already has a fresh copy of this page, it can show it without asking anyone, which is why going back to a page you just visited is so fast.

## Finding the server

Computers on the internet find each other by numeric IP addresses, not names, so the browser must turn `shop.example.com` into an address. This is the job of the Domain Name System.

The browser first asks the operating system, which keeps its own small cache. If the name is not there, the operating system sends a query to a recursive resolver, usually run by the internet provider or a public service. The resolver does the real work. It asks one of the root servers where to find servers for `.com`. The root server replies with a referral to the `.com` servers. The resolver then asks a `.com` server, which replies with a referral to the servers responsible for `example.com`. Finally the resolver asks the `example.com` name server, which returns the IP address for `shop.example.com`. The resolver passes the address back to the browser and caches it for as long as the record allows, often five minutes to an hour.

```text
browser -> resolver: where is shop.example.com?
resolver -> root: where is .com?
root -> resolver: ask the .com servers
resolver -> .com server: where is example.com?
.com server -> resolver: ask ns1.example.com
resolver -> ns1.example.com: where is shop.example.com?
ns1.example.com -> resolver: 203.0.113.42
resolver -> browser: 203.0.113.42
```

When every cache is empty, this takes perhaps 50 to 150 milliseconds. Most of the time some answer is already cached, and the lookup takes almost nothing.

## Opening a connection

With an address in hand, the browser opens a connection to the server. For decades this meant TCP, which begins with a three-step handshake: the browser sends a SYN packet, the server answers with SYN-ACK, and the browser replies with ACK. Only then can data flow. Each step costs one trip across the network, so a server on the other side of the world adds a noticeable delay before a single byte of the page arrives.

Because the address starts with `https`, the connection must also be encrypted. In TLS 1.3, the browser sends a ClientHello listing the encryption methods it supports and a share of a key. The server replies with a ServerHello choosing a method, its own key share, and its certificate, which proves it really is `shop.example.com`. The browser checks that the certificate was signed by an authority it trusts and has not expired. Both sides now derive the same secret key, and everything after this is encrypted.

Newer browsers and servers can use HTTP/3, which runs over QUIC instead of TCP and combines the connection and encryption handshakes into one round trip. On a return visit it can even send the request in the very first packet.

## The request

Now the browser sends the actual request. An HTTP request is a short block of text, or its binary equivalent in HTTP/2 and HTTP/3:

```http
GET /products/tents HTTP/2
Host: shop.example.com
Accept: text/html
Accept-Language: en-US
Cookie: session=8f2c1d
```

The method `GET` asks for a resource without changing anything. The headers tell the server what kind of response the browser can handle, which language it prefers, and which session it belongs to.

## On the server

The request may not reach the shop's own server at all. Many sites sit behind a content delivery network, which keeps copies of pages and files in data centres around the world. If the network's nearest data centre has a fresh copy of the page, it answers straight away. If not, it forwards the request to the origin server.

At the origin, a load balancer chooses one of several application servers. The application reads the session cookie to find out who is asking, queries the database for the tents in stock, fills in an HTML template with the results, and sends the response back. A well-built page is generated in tens of milliseconds; a slow database query can make it take seconds.

## The response

The response starts with a status line and headers:

```http
HTTP/2 200
Content-Type: text/html; charset=utf-8
Cache-Control: max-age=60
Content-Encoding: br
```

Status `200` means success. `Cache-Control` tells the browser and any network caches how long they may reuse this response. `Content-Encoding: br` means the body has been compressed with Brotli, which typically shrinks HTML to a fifth of its size. The body itself, the HTML, follows.

## Building the page

The browser does not wait for the whole HTML file before starting. It parses the HTML as it arrives and builds the Document Object Model, a tree of every element on the page. As it goes, it finds references to other resources: stylesheets, scripts, images and fonts. Each one may need its own request, although they can share the same connection.

Stylesheets block rendering, because the browser cannot know how anything looks until it has the CSS. Scripts can block parsing too, unless they are marked `async` or `defer`, because a script might change the document. This is why performance advice so often comes down to sending less CSS and JavaScript, and sending it sooner.

Once the browser has both the document tree and the styles, it combines them into a render tree, works out the size and position of every box in a step called layout, and then paints pixels to the screen. Images are drawn as they arrive. Fonts may cause text to appear a moment late, or to change shape when the real font replaces a fallback.

## Measuring it

Browsers report several moments that matter to people using a site. Time to First Byte measures how long the server took to start answering. First Contentful Paint marks the first text or image on screen. Largest Contentful Paint marks when the main content, often a large image or headline, has appeared; a good target is under 2.5 seconds. Interaction to Next Paint measures how quickly the page responds when someone clicks or types, and Cumulative Layout Shift measures how much things jump around while loading.

## Making it faster

Most of the advice follows from the steps above. Put a content delivery network in front of your site so that the handshakes happen with a nearby machine. Cache what can be cached, for as long as it can be. Compress text. Send critical CSS early and defer scripts that are not needed for the first view. Size images for the screens that will show them and use modern formats. Keep database queries fast, and measure real visits rather than only tests on a fast office connection, because most of your visitors are on slower phones and networks than you are.
