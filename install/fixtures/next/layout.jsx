import './globals.css'

export default function RootLayout(props) {
	return (
		<html lang="en">
			<body>
				<header>Acme Coffee</header>
				{props.children}
			</body>
		</html>
	)
}
